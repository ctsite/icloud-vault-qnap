//! The service's side of the manager (`/IcloudVault/api/service/v1`): the upgrade protocol of the service's
//! `docs/package-manager-protocol.md`, protocol 1. Each upgrade the website asks for is a job of the page's API with
//! `origin: "service"` and the service's id, so the page shows it while it runs (docs/api.md, "Upgrades the service
//! asks for").

use crate::config::{self, PREVIOUS_NAME};
use crate::docker::Docker;
use crate::jobs::{self, JobFile, NewJob};
use crate::semver::in_range;
use crate::service;
use crate::store::Store;
use crate::{updates, util};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub const PROTOCOL: u32 = 1;

/// An error of the protocol: a status and `{"code", "detail"}`.
#[derive(Debug, PartialEq)]
pub struct ProtoError {
    pub status: u16,
    pub body: Value,
}

fn err(status: u16, code: &str) -> ProtoError {
    ProtoError { status, body: json!({ "code": code }) }
}

fn err_detail(status: u16, code: &str, detail: &str) -> ProtoError {
    ProtoError { status, body: json!({ "code": code, "detail": detail }) }
}

/// The bearer token must be the one this package gave the service's container (it is in the container's
/// environment, so a reinstalled package without its data folder still knows it).
pub fn authorized(d: &Docker, header: &str) -> Result<(), ProtoError> {
    let Some(token) = header.trim().strip_prefix("Bearer ").map(str::trim).filter(|t| t.len() >= 32) else {
        return Err(err(401, "unauthorized"));
    };
    let containers = service::all_managed(d).map_err(|e| err_detail(503, "docker_unavailable", &e.detail()))?;
    for c in containers {
        if !(c.name == config::NAME || c.name == PREVIOUS_NAME) {
            continue;
        }
        let Ok(Some(i)) = d.inspect(&c.id) else { continue };
        if let Some(t) = config::env_of(&i, "ICV_QPKG_TOKEN")
            && util::constant_time_eq(t.as_bytes(), token.as_bytes())
        {
            return Ok(());
        }
    }
    Err(err(401, "unauthorized"))
}

/// The protocol's view of a job.
pub fn view(store: &Store, jf: &JobFile) -> Value {
    let j = &jf.job;
    // Until the image is there and the service has said `proceed`, the upgrade is being prepared.
    let done = |key: &str| j.steps.iter().any(|s| s.key == key && s.status == "done");
    let prepared = done("download") && (done("prepare") || !j.steps.iter().any(|s| s.key == "prepare"));
    let state = match j.status.as_str() {
        "waiting" => "ready",
        "running" if !prepared => "preparing",
        "running" => "running",
        other => other,
    };
    let failure = j.failure.as_ref().map(|f| {
        let reason = match f.reason.as_str() {
            "download_failed" | "disk_full" => "download_failed",
            "health_timeout" => "health_timeout",
            "out_of_memory" => "out_of_memory",
            "exited" => "exited",
            _ => "unknown",
        };
        json!({ "reason": reason, "seconds": f.seconds, "freeBytes": f.free_bytes, "exitCode": f.exit_code })
    });
    let log: Vec<String> = jobs::read_log(store, &j.id)
        .into_iter()
        .map(|e| match (e.msg, e.raw) {
            (Some(m), _) => format!("{} {}", e.time, m.english()),
            (None, Some(r)) => format!("{} {r}", e.time),
            _ => e.time,
        })
        .collect();
    json!({
        "id": j.id,
        "state": state,
        "step": jf.protocol.step,
        "stepStartedAt": jf.protocol.step_started_at,
        "download": { "doneBytes": jf.protocol.done_bytes, "totalBytes": jf.protocol.total_bytes },
        "restartedAt": jf.protocol.restarted_at,
        "failure": failure,
        "log": log,
    })
}

/// `GET /info`.
pub fn info() -> Value {
    json!({ "protocol": PROTOCOL, "manager": crate::version(), "supportedImages": service::SUPPORTED_IMAGES })
}

/// `POST /upgrades`.
pub fn order(store: &Store, d: &Docker, body: &Value) -> Result<(u16, Value), ProtoError> {
    let id = body["id"].as_str().unwrap_or("");
    let from = body["from"].as_str().unwrap_or("");
    let to = body["to"].as_str().unwrap_or("");
    let image = body["image"].as_str().unwrap_or("");
    if !jobs::valid_id(id) || crate::semver::Version::parse(to).is_none() {
        return Err(err_detail(400, "bad_request", "id and to are required"));
    }
    if service::allowed_image(image).is_none() {
        return Err(err(422, "image_not_allowed"));
    }
    if !in_range(service::SUPPORTED_IMAGES, to) {
        let required = updates::package_available(&updates::cached(store)).map(|p| p.version);
        return Err(ProtoError { status: 409, body: json!({ "code": "version_unsupported", "requiredManager": required }) });
    }
    // The same order again (the service retried): the job it started.
    if let Some(jf) = jobs::load_checked(store, id) {
        if jf.job.origin == "service" && jf.job.kind == "upgrade" && jf.params["image"].as_str() == Some(image) {
            return Ok((202, view(store, &jf)));
        }
        return Err(err_detail(409, "conflict", "a job with this id exists"));
    }
    if service::managed(d, config::NAME).map_err(|e| err_detail(503, "docker_unavailable", &e.detail()))?.is_none() {
        return Err(err_detail(409, "conflict", "there is no container"));
    }
    let lock = jobs::lock_or_busy(store).map_err(|_| err(409, "busy"))?;
    let clamp = |k: &str, lo: u64, hi: u64, default: u64| body[k].as_u64().map(|v| v.clamp(lo, hi)).unwrap_or(default);
    let params = json!({
        "image": image,
        "healthTimeoutSeconds": clamp("healthTimeoutSeconds", 10, 3600, 120),
        "stopTimeoutSeconds": clamp("stopTimeoutSeconds", 1, 600, 90),
    });
    let jf = jobs::launch(
        store,
        lock,
        NewJob {
            id: id.to_string(),
            kind: "upgrade".into(),
            origin: "service".into(),
            from: Some(from.to_string()),
            to: Some(to.to_string()),
            plan: None,
            params,
        },
    )
    .map_err(|e| err_detail(500, "internal", &e.message()))?;
    Ok((202, view(store, &jf)))
}

/// Waits a moment for the worker to take a signal in.
fn settle(store: &Store, id: &str, done: impl Fn(&JobFile) -> bool) -> Option<JobFile> {
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        let jf = jobs::load_checked(store, id)?;
        if done(&jf) || Instant::now() >= until {
            return Some(jf);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// `POST /upgrades/{id}/proceed`.
pub fn proceed(store: &Store, id: &str) -> Result<(u16, Value), ProtoError> {
    let jf = jobs::load_checked(store, id).filter(|j| j.job.origin == "service").ok_or_else(|| err(404, "not_found"))?;
    if jf.job.status != "waiting" {
        return Err(err(409, "wrong_state"));
    }
    jobs::mark(store, id, "proceed").map_err(|e| err_detail(500, "internal", &e.to_string()))?;
    let jf = settle(store, id, |j| j.job.status != "waiting").unwrap_or(jf);
    let mut v = view(store, &jf);
    if v["state"] == "ready" {
        v["state"] = json!("running");
    }
    Ok((202, v))
}

/// `DELETE /upgrades/{id}`.
pub fn cancel(store: &Store, id: &str) -> Result<(u16, Value), ProtoError> {
    let jf = jobs::load_checked(store, id).filter(|j| j.job.origin == "service").ok_or_else(|| err(404, "not_found"))?;
    if jf.job.status == "cancelled" {
        return Ok((200, view(store, &jf)));
    }
    let not_proceeded = jf.job.status == "waiting" || (jf.job.status == "running" && !jobs::marker_path(store, id, "proceed").exists());
    if !not_proceeded || jobs::is_final(&jf.job.status) {
        return Err(err(409, "wrong_state"));
    }
    jobs::mark(store, id, "cancel").map_err(|e| err_detail(500, "internal", &e.to_string()))?;
    let jf = settle(store, id, |j| jobs::is_final(&j.job.status)).unwrap_or(jf);
    let mut v = view(store, &jf);
    if !jobs::is_final(&jf.job.status) {
        v["state"] = json!("cancelled");
    }
    Ok((200, v))
}

/// `GET /upgrades/{id}`.
pub fn job(store: &Store, id: &str) -> Result<(u16, Value), ProtoError> {
    let jf = jobs::load_checked(store, id).filter(|j| j.job.origin == "service").ok_or_else(|| err(404, "not_found"))?;
    Ok((200, view(store, &jf)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::{Job, Protocol, steps_of};
    use crate::store::tests::temp_store;

    fn job(status: &str, done: &[&str]) -> JobFile {
        let mut steps = steps_of("upgrade", "service");
        for s in steps.iter_mut() {
            if done.contains(&s.key.as_str()) {
                s.status = "done".into();
            }
        }
        JobFile {
            job: Job {
                id: "u1".into(),
                kind: "upgrade".into(),
                status: status.into(),
                origin: "service".into(),
                from: Some("0.1.0".into()),
                to: Some("0.1.5".into()),
                plan: None,
                steps,
                failure: None,
                result: None,
                started_at: crate::util::now_rfc3339(),
                finished_at: None,
            },
            params: Value::Null,
            protocol: Protocol::default(),
        }
    }

    #[test]
    fn states_follow_the_job() {
        let s = temp_store("proto");
        let state = |status: &str, done: &[&str]| view(&s, &job(status, done))["state"].as_str().unwrap().to_string();
        assert_eq!(state("running", &[]), "preparing");
        assert_eq!(state("running", &["download"]), "preparing", "between the download and waiting");
        assert_eq!(state("waiting", &["download"]), "ready");
        assert_eq!(state("waiting", &["download", "prepare"]), "ready");
        assert_eq!(state("running", &["download", "prepare"]), "running");
        assert_eq!(state("rolled_back", &["download", "prepare"]), "rolled_back");
        let mut j = job("failed", &[]);
        j.job.failure = Some(crate::jobs::Failure::new("disk_full"));
        assert_eq!(view(&s, &j)["failure"]["reason"], "download_failed");
        j.job.failure = Some(crate::jobs::Failure::new("docker_error"));
        assert_eq!(view(&s, &j)["failure"]["reason"], "unknown");
        let _ = std::fs::remove_dir_all(&s.root);
    }
}
