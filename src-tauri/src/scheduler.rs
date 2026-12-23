use crate::pipeline::{self, AppState};
use crate::updater;
use jiff::{SignedDuration, Timestamp};
use std::time::Duration;
use tauri::{AppHandle, Manager};

pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || loop {
        tick(&app);
        std::thread::sleep(Duration::from_secs(30));
    });
}

fn tick(app: &AppHandle) {
    let state = app.state::<AppState>();
    let now = Timestamp::now();
    let (interval, last_scan, read_due, last_update_check) = {
        let store = state.store.lock().unwrap();
        let Ok(settings) = store.settings() else {
            return;
        };
        (
            SignedDuration::from_mins(settings.scan_interval_min.max(1) as i64),
            store.kv_timestamp("last_scan_at"),
            store.scheduled_due(now, &settings).unwrap_or(false),
            store.kv_timestamp("last_update_check_at"),
        )
    };

    let elapsed = |stamp: Option<Timestamp>, min: SignedDuration| {
        stamp.is_none_or(|t| now.duration_since(t) >= min)
    };

    // The evaluator scans first, so avoid walking the same files twice.
    if read_due {
        // Avoid queuing a busy read every tick while another read or a merge rewrite holds the lock.
        let available = z_report_core::engine::lock(&state.store.lock().unwrap(), "read").is_ok();
        if available {
            let _ = pipeline::evaluate_pending(app, "zread");
        }
    } else if elapsed(last_scan, interval) {
        let _ = pipeline::scan(app);
    }

    if elapsed(last_update_check, SignedDuration::from_hours(24))
        && updater::scheduled_check(app).is_ok()
    {
        let store = state.store.lock().unwrap();
        let _ = store.kv_set("last_update_check_at", &now.to_string());
    }
}
