//! The service's side of the manager (`/IcloudVault/api/service/v1`): the protocol of the service's
//! `docs/package-manager-protocol.md`, protocol 1, with the capability `ports`. Each upgrade or change of ports the
//! website asks for is a job of the page's API with `origin: "service"` and the service's id, so the page shows it
//! while it runs (docs/api.md, "What the service asks for").

use crate::config::{self, Mode, Network, World};
use crate::docker::Docker;
use crate::jobs::{self, JobFile, NewJob};
use crate::semver::in_range;
use crate::service;
use crate::store::Store;
use crate::{updates, util};
use serde_json::{Map, Value, json};
use std::time::{Duration, Instant};

pub const PROTOCOL: u32 = 1;
/// What this manager does beyond upgrades.
pub const CAPABILITIES: [&str; 1] = ["ports"];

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
        if !(c.name == config::name() || c.name == config::previous_name()) {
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

/// The log of a job in the protocol's form: English, each line starting with its time.
fn log_lines(store: &Store, id: &str) -> Vec<String> {
    jobs::read_log(store, id)
        .into_iter()
        .map(|e| match (e.msg, e.raw) {
            (Some(m), _) => format!("{} {}", e.time, m.english()),
            (None, Some(r)) => format!("{} {r}", e.time),
            _ => e.time,
        })
        .collect()
}

/// The protocol's view of an upgrade.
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
    let log = log_lines(store, &j.id);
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
    json!({ "protocol": PROTOCOL, "manager": crate::version(), "supportedImages": service::SUPPORTED_IMAGES, "capabilities": CAPABILITIES })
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
    let Some(installed) = service::managed(d, config::name()).map_err(|e| err_detail(503, "docker_unavailable", &e.detail()))? else {
        return Err(err_detail(409, "conflict", "there is no container"));
    };
    let dhcp = config::config_of(&installed).is_some_and(|c| c.network.dhcp());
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
            address: dhcp,
            ports: None,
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
    let jf = service_job(store, id, "upgrade")?;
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
    let jf = service_job(store, id, "upgrade")?;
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
    let jf = service_job(store, id, "upgrade")?;
    Ok((200, view(store, &jf)))
}

/// A job the service asked for, of `kind`.
fn service_job(store: &Store, id: &str, kind: &str) -> Result<JobFile, ProtoError> {
    jobs::load_checked(store, id).filter(|j| j.job.origin == "service" && j.job.kind == kind).ok_or_else(|| err(404, "not_found"))
}

// ---------------------------------------------------------------------------------------------------------------
// Port changes

/// The four ports of a network as the protocol shows them.
pub fn ports_value(n: &Network) -> Value {
    json!({ "httpPort": n.http_port, "httpsPort": n.https_port, "nasHttpPort": n.nas_http_port, "nasHttpsPort": n.nas_https_port })
}

/// `GET /network`.
pub fn network(d: &Docker) -> Result<(u16, Value), ProtoError> {
    let i = service::managed(d, config::name())
        .map_err(|e| err_detail(503, "docker_unavailable", &e.detail()))?
        .ok_or_else(|| err_detail(409, "conflict", "there is no container"))?;
    let c = config::config_of(&i).ok_or_else(|| err_detail(500, "internal", "the container has no configuration"))?;
    let n = &c.network;
    let addressing = match (n.mode, n.dhcp()) {
        (Mode::Nas, _) => Value::Null,
        (Mode::Own, true) => json!("dhcp"),
        (Mode::Own, false) => json!("fixed"),
    };
    let mut v = ports_value(n);
    v["mode"] = json!(n.mode);
    v["addressing"] = addressing;
    v["minPort"] = json!(1);
    v["maxPort"] = json!(config::MAX_PORT);
    v["minNasPort"] = json!(config::MIN_PORT);
    Ok((200, v))
}

/// The outcome of checking new ports: the problems by field, and the network as it would be (by the rule: a NAS side
/// that was the same number follows).
pub struct PortsCheck {
    pub problems: Map<String, Value>,
    pub network: Network,
}

/// Checks the ports the website asks for against `current`.
pub fn check_ports(world: &dyn World, current: &Network, http: i64, https: i64) -> PortsCheck {
    let mut problems = Map::new();
    let mut to = current.clone();
    let follow = |nas: Option<u16>, own: u16| current.mode == Mode::Nas && nas == Some(own);
    let fields = [
        ("httpPort", http, current.http_port, follow(current.nas_http_port, current.http_port)),
        ("httpsPort", https, current.https_port, follow(current.nas_https_port, current.https_port)),
    ];
    for (field, value, was, follows) in fields {
        let port = u16::try_from(value).ok().filter(|p| *p > 0);
        if let Some(p) = port {
            if field == "httpPort" {
                to.http_port = p;
                if follows {
                    to.nas_http_port = Some(p);
                }
            } else {
                to.https_port = p;
                if follows {
                    to.nas_https_port = Some(p);
                }
            }
        }
        if value == i64::from(was) {
            continue;
        }
        let Some(p) = port else {
            problems.insert(field.into(), json!({ "code": "out_of_range", "min": 1, "max": config::MAX_PORT }));
            continue;
        };
        if !follows {
            continue;
        }
        if p < config::MIN_PORT {
            problems.insert(field.into(), json!({ "code": "reserved", "min": config::MIN_PORT, "max": config::MAX_PORT }));
        } else if let Some((kind, name, _)) = world.port_user(p) {
            let by = if kind == "process" { "program" } else { kind };
            let name = if kind == "container" { name } else { None };
            problems.insert(field.into(), json!({ "code": "in_use", "by": by, "name": name }));
        }
    }
    if http == https && http > 0 && http <= i64::from(config::MAX_PORT) {
        let field = if https != i64::from(current.https_port) { "httpsPort" } else { "httpPort" };
        if !problems.contains_key(field) && i64::from(if field == "httpPort" { current.http_port } else { current.https_port }) != http {
            problems.insert(field.into(), json!({ "code": "same" }));
        }
    }
    PortsCheck { problems, network: to }
}

/// The two numbers of a request, or `422 invalid_request`.
fn two_ports(body: &Value) -> Result<(i64, i64), ProtoError> {
    match (body["httpPort"].as_i64(), body["httpsPort"].as_i64()) {
        (Some(h), Some(s)) => Ok((h, s)),
        _ => Err(err(422, "invalid_request")),
    }
}

fn current_network(d: &Docker) -> Result<(Value, Network), ProtoError> {
    let i = service::managed(d, config::name())
        .map_err(|e| err_detail(503, "docker_unavailable", &e.detail()))?
        .ok_or_else(|| err_detail(409, "conflict", "there is no container"))?;
    let c = config::config_of(&i).ok_or_else(|| err_detail(500, "internal", "the container has no configuration"))?;
    Ok((i, c.network))
}

/// `POST /network/ports/check`.
pub fn ports_check(d: &Docker, body: &Value) -> Result<(u16, Value), ProtoError> {
    let (http, https) = two_ports(body)?;
    let (_, current) = current_network(d)?;
    let c = check_ports(&service::Live::new(d), &current, http, https);
    let mut result = ports_value(&c.network);
    result["addressChanges"] = json!(c.network.public_ports() != current.public_ports());
    Ok((200, json!({ "ok": c.problems.is_empty(), "problems": c.problems, "result": result })))
}

/// `POST /network/ports`.
pub fn ports_order(store: &Store, d: &Docker, body: &Value) -> Result<(u16, Value), ProtoError> {
    let id = body["id"].as_str().unwrap_or("");
    if !jobs::valid_id(id) {
        return Err(err_detail(400, "bad_request", "id is required"));
    }
    let (http, https) = two_ports(body)?;
    // The same request again (the service retried): the job it started.
    if let Some(jf) = jobs::load_checked(store, id) {
        let same = jf.params["httpPort"].as_i64() == Some(http) && jf.params["httpsPort"].as_i64() == Some(https);
        if jf.job.origin == "service" && jf.job.kind == "ports" && same {
            return Ok((202, ports_view(store, &jf)));
        }
        return Err(err_detail(409, "conflict", "a job with this id exists"));
    }
    let (installed, current) = current_network(d)?;
    if http == i64::from(current.http_port) && https == i64::from(current.https_port) {
        return Err(err(409, "unchanged"));
    }
    let checked = check_ports(&service::Live::new(d), &current, http, https);
    if let Some((field, p)) = checked.problems.iter().next() {
        let code = p["code"].as_str().unwrap_or("");
        let body = if code == "in_use" {
            ProtoError { status: 409, body: json!({ "code": "port_in_use", "field": field, "by": p["by"], "name": p["name"] }) }
        } else {
            let mut b = json!({ "code": "invalid_port", "field": field, "reason": code });
            for k in ["min", "max"] {
                if let Some(v) = p.get(k) {
                    b[k] = v.clone();
                }
            }
            ProtoError { status: 422, body: b }
        };
        return Err(body);
    }
    let lock = jobs::lock_or_busy(store).map_err(|_| err(409, "busy"))?;
    let clamp = |k: &str, lo: u64, hi: u64, default: u64| body[k].as_u64().map(|v| v.clamp(lo, hi)).unwrap_or(default);
    let params = json!({
        "httpPort": http,
        "httpsPort": https,
        "healthTimeoutSeconds": clamp("healthTimeoutSeconds", 10, 3600, 120),
        "stopTimeoutSeconds": clamp("stopTimeoutSeconds", 1, 600, 90),
    });
    let version = service::version_of(&installed);
    let jf = jobs::launch(
        store,
        lock,
        NewJob {
            id: id.to_string(),
            kind: "ports".into(),
            origin: "service".into(),
            from: Some(version.clone()).filter(|v| !v.is_empty()),
            to: Some(version).filter(|v| !v.is_empty()),
            plan: None,
            params,
            address: current.dhcp(),
            ports: Some(json!({ "from": ports_value(&current), "to": ports_value(&checked.network) })),
        },
    )
    .map_err(|e| err_detail(500, "internal", &e.message()))?;
    Ok((202, ports_view(store, &jf)))
}

/// The protocol's view of a change of ports.
pub fn ports_view(store: &Store, jf: &JobFile) -> Value {
    let j = &jf.job;
    let proceeded = jobs::marker_path(store, &j.id, "proceed").exists();
    let state = match j.status.as_str() {
        "waiting" => "ready",
        "running" if !proceeded => "ready",
        other => other,
    };
    let failure = j.failure.as_ref().map(|f| {
        let reason = match f.reason.as_str() {
            "port_in_use" | "health_timeout" | "out_of_memory" | "exited" => f.reason.as_str(),
            _ => "unknown",
        };
        json!({ "reason": reason, "field": f.about.field, "port": f.about.port, "by": f.about.by, "name": f.about.name, "seconds": f.seconds, "exitCode": f.exit_code })
    });
    let ports = j.ports.clone().unwrap_or(Value::Null);
    json!({
        "id": j.id,
        "state": state,
        "step": if state == "ready" { None } else { jf.protocol.step.clone() },
        "stepStartedAt": jf.protocol.step_started_at,
        "from": ports["from"],
        "to": ports["to"],
        "stoppedAt": jf.protocol.stopped_at,
        "restartedAt": jf.protocol.restarted_at,
        "failure": failure,
        "log": log_lines(store, &j.id),
    })
}

/// `POST /network/ports/{id}/proceed`.
pub fn ports_proceed(store: &Store, id: &str) -> Result<(u16, Value), ProtoError> {
    let jf = service_job(store, id, "ports")?;
    if jobs::is_final(&jf.job.status) || jobs::marker_path(store, id, "proceed").exists() {
        return Err(err(409, "wrong_state"));
    }
    jobs::mark(store, id, "proceed").map_err(|e| err_detail(500, "internal", &e.to_string()))?;
    let jf = settle(store, id, |j| j.job.status != "waiting").unwrap_or(jf);
    let mut v = ports_view(store, &jf);
    if v["state"] == "ready" {
        v["state"] = json!("running");
    }
    Ok((202, v))
}

/// `DELETE /network/ports/{id}`.
pub fn ports_cancel(store: &Store, id: &str) -> Result<(u16, Value), ProtoError> {
    let jf = service_job(store, id, "ports")?;
    if jf.job.status == "cancelled" {
        return Ok((200, ports_view(store, &jf)));
    }
    if jobs::is_final(&jf.job.status) || jobs::marker_path(store, id, "proceed").exists() {
        return Err(err(409, "wrong_state"));
    }
    jobs::mark(store, id, "cancel").map_err(|e| err_detail(500, "internal", &e.to_string()))?;
    let jf = settle(store, id, |j| jobs::is_final(&j.job.status)).unwrap_or(jf);
    let mut v = ports_view(store, &jf);
    v["state"] = json!("cancelled");
    Ok((200, v))
}

/// `GET /network/ports/{id}`.
pub fn ports_job(store: &Store, id: &str) -> Result<(u16, Value), ProtoError> {
    let jf = service_job(store, id, "ports")?;
    Ok((200, ports_view(store, &jf)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::{Job, Protocol, steps_of};
    use crate::store::tests::temp_store;

    fn job(status: &str, done: &[&str]) -> JobFile {
        let mut steps = steps_of("upgrade", "service", false);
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
                ports: None,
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
