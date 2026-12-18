use super::*;
use crate::engine::{ReadCycle, ScanOutcome};
use jiff::{SignedDuration, Timestamp};

const RETRY_DELAY: SignedDuration = SignedDuration::from_mins(30);

impl Store {
    pub fn recover_reads(&self) -> Result<()> {
        let Ok(_lock) = crate::engine::lock(self, "read") else {
            return Ok(());
        };
        self.transaction(|| {
            let now = Timestamp::now();
            let recovered = self.conn.execute(
                "UPDATE read_cycles SET status='interrupted', finished_at=?1,
                   message='Previous owner stopped; unfinished evidence remains pending'
                 WHERE status='running' OR (status='queued' AND started_at<?2)",
                params![
                    now.to_string(),
                    (now - SignedDuration::from_secs(10)).to_string()
                ],
            )?;
            if recovered > 0 {
                self.kv_set("retry_after", &(now + RETRY_DELAY).to_string())?;
                self.conn.execute(
                    "UPDATE eval_runs SET status='error', finished_at=?1, error='Read interrupted'
                     WHERE status='running'",
                    [now.to_string()],
                )?;
            }
            Ok(())
        })
    }

    pub fn queue_read(&self, id: &str, origin: &str, owner: &str, now: &str) -> Result<()> {
        self.conn.execute("INSERT INTO read_cycles(id,origin,status,owner,started_at,heartbeat_at) VALUES(?1,?2,'queued',?3,?4,?4)", params![id,origin,owner,now])?;
        Ok(())
    }

    pub fn read_cycle(&self, id: Option<&str>) -> Result<Option<ReadCycle>> {
        let select = "SELECT id,origin,status,started_at,finished_at,completed_days,total_days,candidate_count,message,scan FROM read_cycles";
        let query = match id {
            Some(_) => format!("{select} WHERE id=?1"),
            None => format!("{select} ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, started_at DESC LIMIT 1"),
        };
        let mut stmt = self.conn.prepare(&query)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(id))?;
        let Some(r) = rows.next()? else {
            return Ok(None);
        };
        let scan: Option<String> = r.get(9)?;
        Ok(Some(ReadCycle {
            id: r.get(0)?,
            origin: r.get(1)?,
            status: r.get(2)?,
            started_at: r.get(3)?,
            finished_at: r.get(4)?,
            completed_days: r.get(5)?,
            total_days: r.get(6)?,
            candidate_count: r.get(7)?,
            message: r.get(8)?,
            scan: scan.map(|s| serde_json::from_str(&s)).transpose()?,
        }))
    }

    pub fn activate_read(&self, id: &str) -> Result<()> {
        self.transaction(|| {
            // Caller holds the OS lock, so any older running owner has stopped.
            let now = Timestamp::now().to_string();
            self.conn.execute(
                "UPDATE read_cycles SET status='interrupted', finished_at=?2,
                   message='Previous owner stopped; unfinished evidence remains pending'
                 WHERE status='running' AND id<>?1",
                params![id, now],
            )?;
            self.conn.execute(
                "UPDATE eval_runs SET status='error', finished_at=?1, error='Read interrupted'
                 WHERE status='running'",
                [&now],
            )?;
            let changed = self.conn.execute(
                "UPDATE read_cycles SET status='running', message='Scanning local evidence'
                 WHERE id=?1 AND status='queued'",
                [id],
            )?;
            anyhow::ensure!(changed == 1, "Read is no longer queued");
            self.kv_set("last_read_attempt_at", &now)
        })
    }

    pub fn read_progress(&self, id: &str, days: usize, scan: &ScanOutcome) -> Result<()> {
        self.conn.execute(
            "UPDATE read_cycles SET total_days=?2,scan=?3,message='Preparing evidence' WHERE id=?1",
            params![id, days as i64, serde_json::to_string(scan)?],
        )?;
        Ok(())
    }

    pub fn finish_read(&self, id: &str, status: &str, message: &str) -> Result<()> {
        self.transaction(|| {
            let now = Timestamp::now();
            let finished_at = now.to_string();
            let read = self
                .conn
                .query_row(
                    "UPDATE read_cycles SET status=?2, message=?3, finished_at=?4 WHERE id=?1
                     RETURNING origin, started_at",
                    params![id, status, message, finished_at],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            let unfinished = matches!(status, "failed" | "cancelled" | "interrupted");
            if unfinished {
                self.conn.execute(
                    "UPDATE eval_runs SET status='error', finished_at=?2, error=?3
                     WHERE cycle_id=?1 AND status='running'",
                    params![id, finished_at, message],
                )?;
            }
            // Only a finished scheduled read consumes its day. Respect an
            // explicit cancellation, but let failed/interrupted reads retry.
            if let Some((_, started_at)) = read.filter(|(origin, _)| {
                origin == "zread" && matches!(status, "completed" | "cancelled")
            }) {
                let started = started_at.parse::<Timestamp>()?;
                self.kv_set(
                    "last_zread_day",
                    &crate::calendar::local_time(started).date().to_string(),
                )?;
            }
            if status == "completed" {
                self.kv_set("last_successful_read_at", &finished_at)?;
                self.kv_set("read_initialized", "true")?;
                self.kv_delete("retry_after")?;
            } else if unfinished {
                self.kv_set("retry_after", &(now + RETRY_DELAY).to_string())?;
            }
            Ok(())
        })
    }

    pub fn heartbeat_read(&self, id: &str, owner: &str) -> Result<()> {
        let changed = self.conn.execute(
            "UPDATE read_cycles SET heartbeat_at=?3 WHERE id=?1 AND owner=?2 AND status IN ('queued','running')",
            params![id, owner, Timestamp::now().to_string()],
        )?;
        if changed == 0 {
            let matches: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM read_cycles WHERE id=?1 AND owner=?2)",
                params![id, owner],
                |r| r.get(0),
            )?;
            anyhow::ensure!(matches, "Read owner mismatch");
        }
        Ok(())
    }

    pub fn cancel_read(&self, id: &str) -> Result<()> {
        self.conn.execute("UPDATE read_cycles SET cancel_requested=1 WHERE id=?1 AND status IN ('queued','running')",[id])?;
        Ok(())
    }

    pub fn read_cancelled(&self, id: &str, leased: bool) -> Result<bool> {
        let (cancel, heartbeat): (bool, String) = self.conn.query_row(
            "SELECT cancel_requested,heartbeat_at FROM read_cycles WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(cancel
            || (leased
                && Timestamp::now().duration_since(heartbeat.parse::<Timestamp>()?)
                    > SignedDuration::from_secs(15)))
    }

    pub fn scheduled_due(&self, now: Timestamp, settings: &Settings) -> Result<bool> {
        let local = crate::calendar::local_time(now);
        let day = local.date().to_string();
        let Some(last) = self.kv_get("last_zread_day") else {
            // First launch must not trigger immediate model usage.
            self.kv_set("last_zread_day", &day)?;
            return Ok(false);
        };
        if last == day
            || self
                .kv_timestamp("retry_after")
                .is_some_and(|retry| retry > now)
        {
            return Ok(false);
        }
        Ok(local.time() >= settings.scheduled_time()?)
    }

    pub fn auto_due(&self, now: Timestamp, throttle: bool) -> Result<bool> {
        self.transaction(|| {
            if !self.settings()?.auto_catchup
                || self.kv_get("read_initialized").as_deref() != Some("true")
            {
                return Ok(false);
            }
            if throttle {
                if self
                    .kv_timestamp("last_auto_check_at")
                    .is_some_and(|s| now.duration_since(s) < SignedDuration::from_mins(15))
                {
                    return Ok(false);
                }
                self.kv_set("last_auto_check_at", &now.to_string())?;
            }
            if self.kv_timestamp("retry_after").is_some_and(|s| s > now) {
                return Ok(false);
            }
            Ok(self
                .kv_timestamp("last_successful_read_at")
                .is_some_and(|s| now.duration_since(s) >= SignedDuration::from_hours(24)))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::SignedDuration as Duration;

    #[test]
    fn earlier_rfc3339_timestamps_keep_their_offset_and_precision() {
        let store = Store::open(":memory:").unwrap();
        store.kv_set("read_initialized", "true").unwrap();
        store
            .kv_set(
                "last_successful_read_at",
                "2026-03-29T01:15:00.123456789+01:00",
            )
            .unwrap();
        let due = "2026-03-30T00:15:00.123456789Z"
            .parse::<Timestamp>()
            .unwrap();
        assert!(!store.auto_due(due - Duration::from_secs(1), false).unwrap());
        assert!(store.auto_due(due, false).unwrap());
    }

    #[test]
    fn scheduled_read_retries_after_failure_and_finishes_once() {
        let store = Store::open(":memory:").unwrap();
        let settings = store
            .patch_settings(&serde_json::json!({"zread_time":"00:00"}))
            .unwrap();
        let now = Timestamp::now();
        let due = |time| store.scheduled_due(time, &settings).unwrap();
        assert!(!due(now));
        store.kv_set("last_zread_day", "2000-01-01").unwrap();
        assert!(due(now));
        let started = now.to_string();
        store
            .queue_read("first", "zread", "desktop", &started)
            .unwrap();
        store.finish_read("first", "failed", "offline").unwrap();
        assert!(!due(now + Duration::from_mins(29)));
        assert!(due(now + Duration::from_mins(31)));
        store
            .queue_read("second", "zread", "desktop", &started)
            .unwrap();
        store.finish_read("second", "completed", "done").unwrap();
        assert!(!due(now));
        assert!(due(now + Duration::from_hours(26)));
    }

    #[test]
    fn cancelling_a_scheduled_read_suppresses_automatic_retries_for_that_day() {
        let store = Store::open(":memory:").unwrap();
        let now = Timestamp::now();
        store
            .queue_read("cancel", "zread", "desktop", &now.to_string())
            .unwrap();
        store
            .finish_read("cancel", "cancelled", "user cancelled")
            .unwrap();
        assert_eq!(
            store.kv_get("last_zread_day"),
            Some(crate::calendar::local_time(now).date().to_string())
        );
        assert!(store.kv_get("last_successful_read_at").is_none());
    }
}
