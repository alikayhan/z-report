use z_report_core::{engine, pipeline};
use z_report_lib::evaluator;
use z_report_lib::models::SessionFacts;
use z_report_lib::store::Store;

fn main() -> anyhow::Result<()> {
    let day = std::env::args()
        .nth(1)
        .unwrap_or_else(z_report_core::engine::today);
    let engine = engine::Engine::new(Store::open_default()?);
    let mut guard = engine.lifecycle.begin_evaluation().unwrap();
    guard.attach_lock(engine::lock(&engine.store.lock().unwrap(), "read")?);
    let mut pending = engine::scan_pending(&engine, &day, &day)?;
    anyhow::ensure!(
        pending.outcome.complete,
        "{}",
        pending.outcome.diagnostics.join("; ")
    );
    let sessions: Vec<SessionFacts> = pending
        .days
        .remove(&day)
        .unwrap_or_default()
        .into_iter()
        .map(|(facts, _)| facts)
        .filter(SessionFacts::has_substance)
        .collect();
    eprintln!(
        "evaluating {} substantial session(s) for {day}",
        sessions.len()
    );
    if sessions.is_empty() {
        return Ok(());
    }

    let result = evaluator::evaluate_day(&pending.settings, &guard, &day, &sessions, || {
        engine.store.lock().unwrap().settings()
    })?;
    eprintln!(
        "served by {} — ${:.2}, {} turns, {:.0}s",
        result.model.as_deref().unwrap_or("?"),
        result.cost_usd.unwrap_or(0.0),
        result.num_turns.unwrap_or(0),
        result.duration_ms.unwrap_or(0) as f64 / 1000.0
    );

    for a in pipeline::prepare_achievements(result.achievements, &sessions) {
        println!("\n## {} (conf {:.2})", a.title, a.confidence);
        println!("{}", a.contribution);
        for o in &a.outcomes {
            println!(
                "  [{}L{}] {}",
                if o.verified { "✓ " } else { "△ " },
                o.evidence_level,
                o.claim
            );
        }
        for u in &a.uncertainties {
            println!("  ? {u}");
        }
    }
    Ok(())
}
