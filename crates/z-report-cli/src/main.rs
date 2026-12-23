mod rpc;
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::os::unix::process::CommandExt;
use std::{
    io::Read,
    process::{Command, Stdio},
};
use z_report_core::{
    engine::{self, Engine},
    store::Store,
};

const USAGE: &str = "Usage: z-report-engine --data-dir PATH rpc";

fn start(engine: &Engine) -> Result<Value> {
    let store = engine.store.lock().unwrap();
    let _launch = engine::lock(&store, "launch")?;
    store.recover_reads()?;
    if let Some(read) = store.read_cycle(None)? {
        if matches!(read.status.as_str(), "running" | "queued") {
            return Ok(json!({"read":read,"owned":false}));
        }
    }
    let id = engine::new_id();
    store.queue_read(&id, "xread", &jiff::Timestamp::now().to_string())?;
    let dir = store
        .path
        .parent()
        .context("Invalid data directory")?
        .to_path_buf();
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg("--data-dir")
        .arg(&dir)
        .arg("worker")
        .arg(&id)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    match command.spawn() {
        Ok(_) => Ok(json!({"read":store.read_cycle(Some(&id))?,"owned":true})),
        Err(e) => {
            store.finish_read(&id, "failed", &format!("Cannot launch read: {e}"))?;
            Err(e.into())
        }
    }
}

fn run() -> Result<Value> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let ["--data-dir", dir, command @ ..] = args.as_slice() else {
        anyhow::bail!(USAGE);
    };
    anyhow::ensure!(
        std::path::Path::new(dir).is_absolute(),
        "Data directory must be absolute"
    );
    std::env::set_var("Z_REPORT_DATA_DIR", dir);
    match command {
        ["rpc"] => {
            let action = serde_json::from_reader(std::io::stdin().take(2_000_000))?;
            rpc::dispatch(&Engine::new(Store::open_default()?), action)
        }
        ["worker", id] => {
            let engine = Engine::new(Store::open_default()?);
            let result = engine::run_read(&engine, id, &|_| {});
            if let Err(ref e) = result {
                let _ = engine.store.lock().unwrap().finish_read(
                    id,
                    if e.to_string().starts_with("busy:") {
                        "busy"
                    } else {
                        "failed"
                    },
                    &e.to_string(),
                );
            }
            Ok(json!(result?))
        }
        _ => anyhow::bail!(USAGE),
    }
}

fn main() {
    unsafe {
        libc::umask(0o077);
    }
    match run() {
        Ok(data) => println!("{}", json!({"ok":true,"data":data})),
        Err(e) => {
            let message = format!("{e:#}");
            let (code, exit) = if message.starts_with("busy:") {
                ("busy", 3)
            } else if message.starts_with("conflict:") {
                ("conflict", 4)
            } else {
                ("request_failed", 2)
            };
            eprintln!("{message}");
            println!(
                "{}",
                json!({"ok":false,"error":{"code":code,"message":message}})
            );
            std::process::exit(exit);
        }
    }
}
