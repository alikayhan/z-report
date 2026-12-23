use anyhow::Result;
use serde::Deserialize;
use serde_json::{json, Value};
use z_report_core::{
    calendar,
    engine::{self, Engine},
    export,
    models::*,
    pipeline,
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    Scan,
    ReadStart,
    ReadStatus {
        id: String,
    },
    ReadCancel {
        id: String,
    },
    Candidates {
        status: String,
    },
    EditCandidate {
        id: String,
        revision: i64,
        title: String,
        contribution: String,
        outcomes: Vec<Outcome>,
    },
    ApproveCandidate {
        id: String,
        revision: i64,
    },
    DiscardCandidate {
        id: String,
        revision: i64,
    },
    RestoreCandidate {
        id: String,
        revision: i64,
    },
    MergeCandidates {
        ids: Vec<String>,
        revisions: Vec<i64>,
    },
    Journal {
        from: String,
        to: String,
        query: Option<String>,
    },
    Export {
        from: String,
        to: String,
    },
    UpdateSettings {
        patch: Value,
    },
}

fn dates(from: &str, to: &str) -> Result<()> {
    calendar::parse(from)?;
    calendar::parse(to)?;
    anyhow::ensure!(from <= to, "Start date must precede end date");
    Ok(())
}

pub fn dispatch(engine: &Engine, action: Action) -> Result<Value> {
    match action {
        Action::ReadStart => return crate::start(engine),
        Action::Scan => return Ok(serde_json::to_value(engine::scan(engine)?)?),
        _ => {}
    }
    let store = engine.store.lock().unwrap();
    let value = match action {
        Action::ReadStatus { id } => json!(store.read_cycle(Some(&id))?),
        Action::ReadCancel { id } => {
            store.cancel_read(&id)?;
            json!(store.read_cycle(Some(&id))?)
        }
        Action::Candidates { status } => {
            anyhow::ensure!(
                ["pending", "discarded", "approved"].contains(&status.as_str()),
                "Invalid candidate status"
            );
            json!(store.candidates_by_status(&status)?)
        }
        Action::EditCandidate {
            id,
            revision,
            title,
            contribution,
            outcomes,
        } => {
            store.edit_candidate(&id, Some(revision), &title, &contribution, &outcomes)?;
            pipeline::link_related(&store)?;
            json!(store.candidate(&id)?)
        }
        Action::ApproveCandidate { id, revision } => {
            let id = store.approve(&id, Some(revision), false)?;
            pipeline::link_related(&store)?;
            json!({"id":id})
        }
        Action::DiscardCandidate { id, revision } => {
            store.transition(&id, Some(revision), "discarded")?;
            pipeline::link_related(&store)?;
            json!(null)
        }
        Action::RestoreCandidate { id, revision } => {
            store.transition(&id, Some(revision), "pending")?;
            pipeline::link_related(&store)?;
            json!(null)
        }
        Action::MergeCandidates { ids, revisions } => {
            let c = store.merge(&ids, Some(&revisions))?;
            pipeline::link_related(&store)?;
            json!(c)
        }
        Action::Journal { from, to, query } => {
            dates(&from, &to)?;
            json!(store.journal_range(&from, &to, query.as_deref().filter(|q| !q.is_empty()))?)
        }
        Action::Export { from, to } => {
            dates(&from, &to)?;
            let entries = store.journal_range(&from, &to, None)?;
            json!({"markdown":export::to_markdown(&entries,&from,&to),"entries":entries})
        }
        Action::UpdateSettings { patch } => json!(store.patch_settings(&patch)?),
        Action::ReadStart | Action::Scan => unreachable!(),
    };
    Ok(value)
}
