use crate::{
    calendar, evaluator, gitfacts, ingest,
    lifecycle::{EvaluatorGuard, Lifecycle},
    models::*,
    pipeline,
    store::Store,
};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{File, OpenOptions},
    io::Read,
    os::fd::AsRawFd,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

pub use crate::store::DATABASE_VERSION;

pub const EVAL_WINDOW_DAYS: i64 = 15;
pub const PROTOCOL: u32 = 1;

pub struct Engine {
    pub store: Mutex<Store>,
    pub lifecycle: Lifecycle,
    pub availability: Mutex<evaluator::Availability>,
}

impl Engine {
    pub fn new(store: Store) -> Self {
        Self {
            store: Mutex::new(store),
            lifecycle: Lifecycle::default(),
            availability: Mutex::new(evaluator::Availability::default()),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ScanOutcome {
    pub updated: u32,
    pub complete: bool,
    pub diagnostics: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReadCycle {
    pub id: String,
    pub origin: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub completed_days: u32,
    pub total_days: u32,
    pub candidate_count: u32,
    pub message: String,
    pub scan: Option<ScanOutcome>,
}

pub fn today() -> String {
    crate::calendar::local_time(jiff::Timestamp::now())
        .date()
        .to_string()
}
pub fn new_id() -> String {
    let mut bytes = [0u8; 16];
    File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .expect("OS randomness unavailable");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn lock(store: &Store, name: &str) -> Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(store.path.with_extension(format!("{name}.lock")))?;
    anyhow::ensure!(
        unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0,
        "busy: another process is using this store"
    );
    Ok(file)
}

pub fn scan(engine: &Engine) -> Result<ScanOutcome> {
    Ok(scan_sources(engine, |_, _| {})?.0)
}

// Only snapshots verified against this scan and these exclusions may be sent.
// A missing, stale or malformed transcript must never revive cached private facts.
fn scan_sources(
    engine: &Engine,
    mut verified: impl FnMut(String, String),
) -> Result<(ScanOutcome, Settings)> {
    use sha2::{Digest, Sha256};
    let (_scan_lock, settings, mut known) = {
        let s = engine.store.lock().unwrap();
        (
            lock(&s, "scan")?,
            s.settings()?,
            s.session_content_hashes()?,
        )
    };
    let (files, mut diagnostics) = ingest::discover_checked();
    let stale_before = jiff::Timestamp::now().as_second() - 90 * 86_400;
    let mut updated = 0;
    let filter = ingest::TranscriptFilter::new(&settings);
    let policy = Sha256::digest(serde_json::to_vec(&(
        &settings.excluded_repos,
        settings.retain_prompts,
    ))?);
    let policy_prefix = format!("v2:{policy:x}:");
    for file in &files {
        if (file.mtime as i64) < stale_before {
            continue;
        }
        let prefix = format!("{policy_prefix}{}:", file.fingerprint);
        let cached = known.remove_entry(&file.session_id);
        let was_known = cached.is_some();
        if let Some((id, hash)) = cached.filter(|(_, hash)| hash.starts_with(&prefix)) {
            verified(id, hash);
            continue;
        }
        let (mut facts, digest) = match filter.parse(file) {
            Ok(parsed) => parsed,
            Err(error) => {
                diagnostics.push(format!("{}: {error}", file.path.display()));
                continue;
            }
        };
        gitfacts::correlate(&mut facts);
        if filter.excludes(&facts) || (facts.last_ts.is_none() && !facts.has_substance()) {
            if was_known {
                engine
                    .store
                    .lock()
                    .unwrap()
                    .forget_session(&file.session_id)?;
            }
            continue;
        }
        let Some(day) = ingest::session_day(&facts) else {
            if facts.has_substance() {
                diagnostics.push(format!(
                    "{}: evidence has no valid timestamp",
                    file.path.display()
                ));
            }
            continue;
        };
        let hash = format!("{prefix}{digest}");
        let changed = engine
            .store
            .lock()
            .unwrap()
            .upsert_session_if_changed(facts, &day, &hash)?;
        updated += u32::from(changed);
        verified(file.session_id.clone(), hash);
    }
    let complete = diagnostics.is_empty();
    let store = engine.store.lock().unwrap();
    if complete {
        let day = today();
        if settings.retention_days > 0 {
            store.prune_candidates_older_than(&calendar::offset(
                &day,
                -(settings.retention_days as i64),
            ))?;
        }
        store.prune_sessions_older_than(&calendar::offset(&day, -97))?;
        // Discovery failures never remove evidence that temporarily became unreadable.
        store.delete_sessions_missing_from(
            &files
                .iter()
                .map(|f| f.session_id.clone())
                .collect::<Vec<_>>(),
        )?;
        store.kv_set("last_scan_at", &jiff::Timestamp::now().to_string())?;
    }
    Ok((
        ScanOutcome {
            updated,
            complete,
            diagnostics,
        },
        settings,
    ))
}

struct Monitor {
    done: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Drop for Monitor {
    fn drop(&mut self) {
        self.done.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

pub fn run_read(
    engine: &Engine,
    id: &str,
    leased: bool,
    notify: &dyn Fn(&ReadCycle),
) -> Result<ReadCycle> {
    let mut busy = match engine.lifecycle.begin_evaluation() {
        Some(guard) => guard,
        None => {
            engine
                .store
                .lock()
                .unwrap()
                .finish_read(id, "busy", "A read or update is active")?;
            anyhow::bail!("busy: a read or update is active");
        }
    };
    let store = engine.store.lock().unwrap();
    let shared_lock = match lock(&store, "read") {
        Ok(lock) => lock,
        Err(e) => {
            store.finish_read(id, "busy", &e.to_string())?;
            return Err(e);
        }
    };
    busy.attach_lock(shared_lock);
    let cycle = store.read_cycle(Some(id))?.context("Read not found")?;
    if cycle.origin == "auto" && !store.auto_due(jiff::Timestamp::now(), false)? {
        store.finish_read(id, "skipped", "Recent work is already up to date")?;
        return Ok(store.read_cycle(Some(id))?.unwrap());
    }
    store.activate_read(id)?;
    let path = store.path.clone();
    drop(store);
    let cancel = busy.cancel_token();
    let done = Arc::new(AtomicBool::new(false));
    let done_thread = done.clone();
    let owned_id = id.to_string();
    let monitor = Monitor {
        done,
        thread: Some(std::thread::spawn(move || {
            let Ok(store) = Store::open(path) else {
                cancel.store(true, Ordering::SeqCst);
                return;
            };
            while !done_thread.load(Ordering::SeqCst) {
                if store.read_cancelled(&owned_id, leased).unwrap_or(true) {
                    cancel.store(true, Ordering::SeqCst);
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        })),
    };
    let result = evaluate(engine, id, &cycle.origin, &busy, notify);
    let cancelled = busy.cancelled();
    drop(monitor);
    let store = engine.store.lock().unwrap();
    match result {
        Ok(()) if !cancelled => store.finish_read(id, "completed", "Read complete")?,
        Ok(()) => store.finish_read(
            id,
            "cancelled",
            "Read cancelled; unfinished evidence remains pending",
        )?,
        Err(e) => store.finish_read(
            id,
            if cancelled { "cancelled" } else { "failed" },
            &e.to_string(),
        )?,
    }
    let cycle = store.read_cycle(Some(id))?.unwrap();
    notify(&cycle);
    Ok(cycle)
}

#[derive(Default)]
pub struct PendingDay {
    pub sessions: Vec<SessionFacts>,
    // Even an empty session must be marked evaluated for this snapshot.
    versions: Vec<(String, String)>,
}

pub struct PendingRead {
    pub outcome: ScanOutcome,
    pub settings: Settings,
    pub days: BTreeMap<String, PendingDay>,
}

pub fn scan_pending(engine: &Engine, start: &str, end: &str) -> Result<PendingRead> {
    let mut eligible = HashMap::new();
    let (outcome, settings) = scan_sources(engine, |id, hash| {
        eligible.insert(id, hash);
    })?;
    let filter = ingest::TranscriptFilter::new(&settings);
    let store = engine.store.lock().unwrap();
    let mut days: BTreeMap<String, PendingDay> = BTreeMap::new();
    for (day, facts, hash) in store.pending_snapshots(start, end)? {
        let Some((id, verified)) = eligible.remove_entry(&facts.session_id) else {
            continue;
        };
        if verified != hash || filter.excludes(&facts) {
            continue;
        }
        let pending = days.entry(day).or_default();
        pending.versions.push((id, hash));
        if facts.has_substance() {
            pending.sessions.push(facts);
        }
    }
    Ok(PendingRead {
        outcome,
        settings,
        days,
    })
}

fn evaluate(
    engine: &Engine,
    id: &str,
    origin: &str,
    busy: &EvaluatorGuard,
    notify: &dyn Fn(&ReadCycle),
) -> Result<()> {
    anyhow::ensure!(!busy.cancelled(), "Read cancelled");
    let end = today();
    let start = calendar::offset(&end, -(EVAL_WINDOW_DAYS - 1));
    let PendingRead {
        outcome,
        settings,
        days,
    } = scan_pending(engine, &start, &end)?;
    let store = engine.store.lock().unwrap();
    store.read_progress(id, days.len(), &outcome)?;
    notify(&store.read_cycle(Some(id))?.unwrap());
    drop(store);
    for (day, PendingDay { versions, sessions }) in days {
        anyhow::ensure!(!busy.cancelled(), "Read cancelled");
        let mut run = EvalRun {
            id: new_id(),
            day: day.clone(),
            kind: origin.into(),
            started_at: jiff::Timestamp::now().to_string(),
            finished_at: None,
            status: "running".into(),
            model: None,
            cost_usd: None,
            num_turns: None,
            duration_ms: None,
            session_count: sessions.len() as i64,
            candidate_count: 0,
            error: None,
        };
        let candidates = if sessions.is_empty() {
            Vec::new()
        } else {
            engine.store.lock().unwrap().insert_cycle_run(id, &run)?;
            match evaluator::evaluate_day(&settings, busy, &day, &sessions, || {
                engine.store.lock().unwrap().settings()
            }) {
                Ok(result) => {
                    let candidates = pipeline::build_candidates(
                        &day,
                        &sessions,
                        result.achievements,
                        result.model.clone(),
                    );
                    run.status = "ok".into();
                    run.model = result.model;
                    run.error = result.note;
                    run.cost_usd = result.cost_usd;
                    run.num_turns = result.num_turns;
                    run.duration_ms = result.duration_ms;
                    run.candidate_count = candidates.len() as i64;
                    run.finished_at = Some(jiff::Timestamp::now().to_string());
                    candidates
                }
                Err(e) => {
                    run.status = "error".into();
                    run.error = Some(e.to_string());
                    run.finished_at = Some(jiff::Timestamp::now().to_string());
                    engine.store.lock().unwrap().insert_cycle_run(id, &run)?;
                    return Err(e);
                }
            }
        };
        anyhow::ensure!(!busy.cancelled(), "Read cancelled");
        let store = engine.store.lock().unwrap();
        store.replace_day(
            id,
            &day,
            &versions,
            &candidates,
            (!sessions.is_empty()).then_some(&run),
        )?;
        pipeline::link_related(&store)?;
        notify(&store.read_cycle(Some(id))?.unwrap());
    }
    anyhow::ensure!(
        outcome.complete,
        "Some evidence could not be scanned: {}",
        outcome.diagnostics.join("; ")
    );
    Ok(())
}

pub fn rewrite_merged(
    engine: &Engine,
    stitched: &Candidate,
    parts: &[(String, String)],
    notify: &dyn Fn(),
) {
    let Some(mut busy) = engine.lifecycle.begin_rewrite() else {
        return;
    };
    let settings = {
        let store = engine.store.lock().unwrap();
        let Ok(lock) = lock(&store, "read") else {
            return;
        };
        busy.attach_lock(lock);
        let Ok(settings) = store.settings() else {
            return;
        };
        settings
    };
    if let Ok((title, contribution)) = evaluator::rewrite_merged(&settings, &busy, parts) {
        let store = engine.store.lock().unwrap();
        let _ = store.edit_candidate(
            &stitched.id,
            Some(stitched.revision),
            &title,
            &contribution,
            &stitched.outcomes,
        );
        let _ = pipeline::link_related(&store);
    }
    notify();
}
