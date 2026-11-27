//! The service's container as the page sees it: `GET /service`, its resource use, its log, the port check.

use crate::config::{self, Config, LABEL_MANAGED, NAME, PREVIOUS_NAME};
use crate::docker::{self, Docker, Listed};
use crate::error::ApiError;
use crate::msg::Msg;
use crate::store::Store;
use crate::util;
use crate::{dbfile, jobs, sys};
use serde_json::{Value, json};
use std::time::Duration;

pub const REPOSITORY: &str = "ghcr.io/ctsite/icloud-vault";
/// The image repositories an upgrade may install, by digest.
pub const ALLOWED_REPOSITORIES: [&str; 2] = ["ghcr.io/ctsite/icloud-vault", "docker.io/ctsite/icloud-vault"];

/// The version of the service this package installs, unless a build says otherwise (`ICVQ_DEFAULT_IMAGE`).
pub const DEFAULT_IMAGE: &str = match option_env!("ICVQ_DEFAULT_IMAGE") {
    Some(v) if !v.is_empty() => v,
    _ => "0.1.0",
};
/// The digest of that version's image, when the build knows it (`ICVQ_DEFAULT_DIGEST`, `sha256:…`).
pub const DEFAULT_DIGEST: Option<&str> = match option_env!("ICVQ_DEFAULT_DIGEST") {
    Some(v) if !v.is_empty() => Some(v),
    _ => None,
};
/// The image versions this package can run (`ICVQ_SUPPORTED_IMAGES`).
pub const SUPPORTED_IMAGES: &str = match option_env!("ICVQ_SUPPORTED_IMAGES") {
    Some(v) if !v.is_empty() => v,
    _ => ">=0.1.0, <0.2.0",
};

/// The image reference an install pulls: by digest when the build pinned one, else by tag.
pub fn default_reference() -> (String, String) {
    match DEFAULT_DIGEST {
        Some(d) => (REPOSITORY.to_string(), d.to_string()),
        None => (REPOSITORY.to_string(), DEFAULT_IMAGE.to_string()),
    }
}

pub fn reference_string(repository: &str, reference: &str) -> String {
    if reference.starts_with("sha256:") { format!("{repository}@{reference}") } else { format!("{repository}:{reference}") }
}

/// An image by digest of the project's repositories (`ghcr.io/ctsite/icloud-vault@sha256:<64 hex>`): the repository
/// and the digest.
pub fn allowed_image(image: &str) -> Option<(String, String)> {
    let (repo, digest) = image.split_once('@')?;
    let hex = digest.strip_prefix("sha256:")?;
    if !ALLOWED_REPOSITORIES.contains(&repo) || hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
        return None;
    }
    Some((repo.to_string(), digest.to_string()))
}

/// The managed container with `name`, inspected.
pub fn managed(d: &Docker, name: &str) -> docker::Result<Option<Value>> {
    let Some(l) = d.find(name)? else { return Ok(None) };
    if l.label(LABEL_MANAGED) != Some("1") {
        return Ok(None);
    }
    d.inspect(&l.id)
}

/// Every container of this package (the service's, and the one kept aside during an upgrade).
pub fn all_managed(d: &Docker) -> docker::Result<Vec<Listed>> {
    Ok(d.list()?.into_iter().filter(|c| c.label(LABEL_MANAGED) == Some("1")).collect())
}

/// The page's status of a container (docs/api.md, "Container").
pub fn status_of(i: &Value) -> &'static str {
    let st = &i["State"];
    if st["Restarting"].as_bool() == Some(true) {
        return "restarting";
    }
    if st["Running"].as_bool() == Some(true) {
        return match st["Health"]["Status"].as_str() {
            Some("starting") => "starting",
            Some("unhealthy") => "unhealthy",
            _ => "running",
        };
    }
    match st["Status"].as_str() {
        Some("exited") if st["ExitCode"].as_i64().unwrap_or(0) != 0 => "exited",
        _ => "stopped",
    }
}

/// The version of the image a container runs (its OCI label).
pub fn version_of(i: &Value) -> String {
    i["Config"]["Labels"]["org.opencontainers.image.version"].as_str().unwrap_or("").to_string()
}

pub fn container_view(i: &Value) -> Value {
    let status = status_of(i);
    let st = &i["State"];
    let running = st["Running"].as_bool() == Some(true);
    let id = i["Id"].as_str().unwrap_or("");
    json!({
        "name": i["Name"].as_str().unwrap_or("").trim_start_matches('/'),
        "id": &id[..id.len().min(12)],
        "daemon": "system-docker",
        "status": status,
        "startedAt": st["StartedAt"].as_str().and_then(util::docker_time),
        "finishedAt": if running { None } else { st["FinishedAt"].as_str().and_then(util::docker_time) },
        "exitCode": if status == "exited" { st["ExitCode"].as_i64() } else { None },
        "restartCount": i["RestartCount"].as_i64().unwrap_or(0),
        "version": version_of(i),
        "image": i["Config"]["Image"].as_str().unwrap_or(""),
    })
}

/// The settings of the container that went away last, and why (`removed`, `failed`).
pub fn previous(store: &Store) -> (Option<Config>, Option<String>) {
    match store.read::<Value>("previous") {
        Some(v) => (serde_json::from_value(v["config"].clone()).ok(), v["kind"].as_str().map(str::to_string)),
        None => (None, None),
    }
}

pub fn set_previous(store: &Store, config: &Config, kind: &str) {
    let _ = store.write("previous", &json!({ "config": config, "kind": kind }));
}

/// A container left aside by an upgrade whose worker died (`icloud-vault-previous` while `icloud-vault` is gone) is
/// put back under its name, as the rollback would have done. Only while no job runs.
pub fn recover(store: &Store, d: &Docker) {
    let Ok(Some(_lock)) = jobs::try_lock(store, Duration::ZERO) else { return };
    let (Ok(None), Ok(Some(prev))) = (managed(d, NAME), managed(d, PREVIOUS_NAME)) else { return };
    let id = prev["Id"].as_str().unwrap_or("").to_string();
    if d.rename(&id, NAME).is_ok() {
        let _ = d.set_restart(&id, "unless-stopped");
        let _ = d.start(&id);
    }
}

/// `GET /service`.
pub fn view(store: &Store, d: &Docker) -> Result<Value, ApiError> {
    let job = jobs::active(store);
    if job.is_none() {
        recover(store, d);
    }
    let job = jobs::active(store).map(|j| json!(j));
    if let Some(i) = managed(d, NAME)? {
        let config = config::config_of(&i);
        let code = config.as_ref().and_then(|c| dbfile::setup_code(&sys::host(&c.folders.data)));
        return Ok(json!({
            "installed": true,
            "container": container_view(&i),
            "config": config,
            "setupCode": code,
            "job": job,
        }));
    }
    let (prev, kind) = previous(store);
    let (repo, reference) = default_reference();
    let size = crate::updates::cached(store).default_image_size;
    Ok(json!({
        "installed": false,
        "container": null,
        "config": null,
        "setupCode": null,
        "job": job,
        "defaults": config::defaults(|p| port_problem(d, p, None)),
        "previous": prev,
        "previousKind": if prev.is_some() { kind } else { None },
        "image": { "version": DEFAULT_IMAGE, "reference": reference_string(&repo, &reference), "sizeBytes": size.unwrap_or(0) },
    }))
}

/// `GET /service/stats`.
pub fn stats(d: &Docker) -> Result<Value, ApiError> {
    let none = json!({ "cpuPercent": null, "memoryBytes": null, "memoryLimitBytes": null });
    let Some(i) = managed(d, NAME)? else { return Ok(none) };
    if i["State"]["Running"].as_bool() != Some(true) {
        return Ok(none);
    }
    let s = d.stats(i["Id"].as_str().unwrap_or(""))?;
    let (cpu, mem, limit) = docker::stats_summary(&s);
    Ok(json!({ "cpuPercent": cpu, "memoryBytes": mem, "memoryLimitBytes": limit }))
}

/// One line of the container's output: Docker's time stamp, the level the service's log format names, the text.
pub fn parse_line(line: &str) -> Value {
    let line = util::strip_ansi(line.trim_end_matches('\r'));
    let (time, text) = match line.split_once(' ') {
        Some((ts, rest)) if util::parse_rfc3339(ts).is_some() => (util::docker_time(ts), rest.to_string()),
        _ => (None, line.clone()),
    };
    let level = level_of(&text);
    json!({ "time": time, "level": level, "text": text })
}

/// The level of a line in the service's log format: text (`2026-… INFO target: message`) or JSON lines.
fn level_of(text: &str) -> Option<&'static str> {
    let t = text.trim_start();
    let word = if t.starts_with('{') {
        serde_json::from_str::<Value>(t).ok().and_then(|v| v["level"].as_str().map(str::to_ascii_uppercase))
    } else {
        t.split_whitespace()
            .take(3)
            .map(|w| w.trim_matches(|c: char| !c.is_ascii_alphabetic()).to_ascii_uppercase())
            .find(|w| matches!(w.as_str(), "ERROR" | "WARN" | "WARNING" | "INFO" | "DEBUG" | "TRACE"))
    }?;
    Some(match word.as_str() {
        "ERROR" => "error",
        "WARN" | "WARNING" => "warn",
        "INFO" => "info",
        "DEBUG" | "TRACE" => "debug",
        _ => return None,
    })
}

/// `GET /service/logs?tail=&level=`.
pub fn logs(d: &Docker, tail: usize, errors_only: bool) -> Result<Value, ApiError> {
    let Some(i) = managed(d, NAME)? else { return Err(ApiError::new(409, "conflict", msg!("There is no container yet"))) };
    let id = i["Id"].as_str().unwrap_or("");
    // With a level, the lines are chosen from more of the log.
    let want = if errors_only { 5000 } else { tail + 1 };
    let bytes = d.logs(id, Some(want), 32 << 20)?;
    let mut lines: Vec<Value> = String::from_utf8_lossy(&bytes).lines().filter(|l| !l.trim().is_empty()).map(parse_line).collect();
    let mut truncated = lines.len() >= want;
    if errors_only {
        lines.retain(|l| matches!(l["level"].as_str(), Some("error" | "warn")));
    }
    if lines.len() > tail {
        lines.drain(..lines.len() - tail);
        truncated = true;
    }
    Ok(json!({ "lines": lines, "truncated": truncated }))
}

/// `GET /service/logs/download`: every line Docker keeps, as `<time> <text>`, at most 20 MB (the newest), and the
/// file name.
pub fn log_file(d: &Docker) -> Result<(String, Vec<u8>), ApiError> {
    let Some(i) = managed(d, NAME)? else { return Err(ApiError::new(409, "conflict", msg!("There is no container yet"))) };
    let bytes = d.logs(i["Id"].as_str().unwrap_or(""), None, 64 << 20)?;
    let mut out = String::new();
    for l in String::from_utf8_lossy(&bytes).lines() {
        let v = parse_line(l);
        match v["time"].as_str() {
            Some(t) => out.push_str(&format!("{t} {}\n", v["text"].as_str().unwrap_or(""))),
            None => out.push_str(&format!("{}\n", v["text"].as_str().unwrap_or(""))),
        }
    }
    const LIMIT: usize = 20 << 20;
    let mut body = out.into_bytes();
    if body.len() > LIMIT {
        let cut = body.len() - LIMIT;
        let start = body[cut..].iter().position(|b| *b == b'\n').map(|p| cut + p + 1).unwrap_or(cut);
        body.drain(..start);
    }
    Ok((format!("icloud-vault-{}.log", util::file_stamp(util::now_secs())), body))
}

// ---------------------------------------------------------------------------------------------------------------
// Ports

/// Who uses `port`, or `None` when it is free. The container this package installed counts as free (`own`).
pub fn port_user(d: &Docker, port: u16, own: Option<&str>) -> Option<(&'static str, Option<String>, Msg)> {
    let own_id = own.map(str::to_string).or_else(|| managed(d, NAME).ok().flatten().and_then(|i| i["Id"].as_str().map(str::to_string)));
    let mut daemons = vec![Docker::from_env()];
    daemons.extend(Docker::container_station());
    for daemon in &daemons {
        for c in daemon.list().unwrap_or_default() {
            if c.ports.contains(&port) && own_id.as_deref() != Some(c.id.as_str()) && c.label(LABEL_MANAGED) != Some("1") {
                let m = msg!("Another container uses this port ({name})", name = &c.name);
                return Some(("container", Some(c.name), m));
            }
            if c.ports.contains(&port) && c.label(LABEL_MANAGED) == Some("1") {
                // This package's own container (or the one kept aside): free for it.
                return None;
            }
        }
    }
    match sys::listener(port) {
        Some(name) if name.as_deref().is_some_and(sys::is_qts_program) => Some(("qts", Some("QTS".into()), msg!("QTS uses this port"))),
        Some(_) if sys::qts_ports().contains(&port) => Some(("qts", Some("QTS".into()), msg!("QTS uses this port"))),
        Some(Some(name)) => Some(("process", Some(name.clone()), msg!("Another program on the NAS uses this port ({name})", name = name))),
        Some(None) => Some(("process", None, msg!("Another program on the NAS uses this port"))),
        None if sys::qts_ports().contains(&port) => Some(("qts", Some("QTS".into()), msg!("QTS uses this port"))),
        None => None,
    }
}

/// The port's problem for a config, or `None` when it can be used.
pub fn port_problem(d: &Docker, port: u16, own: Option<&str>) -> Option<Msg> {
    if port < config::MIN_PORT {
        return Some(msg!("Enter a port from {min} to {max}", min = config::MIN_PORT, max = config::MAX_PORT));
    }
    port_user(d, port, own).map(|(_, _, m)| m)
}

/// `POST /check/port`.
pub fn check_port(d: &Docker, port: i64) -> Value {
    if !(i64::from(config::MIN_PORT)..=i64::from(config::MAX_PORT)).contains(&port) {
        return json!({ "valid": false, "available": false, "usedBy": null,
            "msg": msg!("Enter a port from {min} to {max}", min = config::MIN_PORT, max = config::MAX_PORT) });
    }
    match port_user(d, port as u16, None) {
        Some((kind, name, m)) => json!({ "valid": true, "available": false, "usedBy": { "kind": kind, "name": name }, "msg": m }),
        None => json!({ "valid": true, "available": true, "usedBy": null, "msg": msg!("This port is free") }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses() {
        let s = |v: Value| status_of(&json!({ "State": v }));
        assert_eq!(s(json!({ "Running": true, "Health": { "Status": "healthy" } })), "running");
        assert_eq!(s(json!({ "Running": true, "Health": { "Status": "starting" } })), "starting");
        assert_eq!(s(json!({ "Running": true, "Health": { "Status": "unhealthy" } })), "unhealthy");
        assert_eq!(s(json!({ "Running": true, "Restarting": true })), "restarting");
        assert_eq!(s(json!({ "Running": false, "Status": "exited", "ExitCode": 0 })), "stopped");
        assert_eq!(s(json!({ "Running": false, "Status": "exited", "ExitCode": 3 })), "exited");
        assert_eq!(s(json!({ "Running": false, "Status": "created" })), "stopped");
    }

    #[test]
    fn parses_the_service_log() {
        let v = parse_line("2026-11-24T02:16:12.123456789Z 2026-11-24T02:16:12.1Z  INFO icloud_vault::serve: listening on 8484");
        assert_eq!(v["time"], "2026-11-24T02:16:12Z");
        assert_eq!(v["level"], "info");
        assert_eq!(v["text"], "2026-11-24T02:16:12.1Z  INFO icloud_vault::serve: listening on 8484");
        assert_eq!(parse_line("2026-11-24T02:16:12Z \u{1b}[31mERROR\u{1b}[0m failed")["level"], "error");
        assert_eq!(parse_line("2026-11-24T02:16:12Z {\"level\":\"WARN\",\"fields\":{}}")["level"], "warn");
        assert_eq!(parse_line("2026-11-24T02:16:12Z first-run setup code: 7KQ2-RM9X-HN3S")["level"], Value::Null);
    }

    #[test]
    fn only_the_projects_images_by_digest() {
        let d = "sha256:".to_string() + &"a".repeat(64);
        assert!(allowed_image(&format!("ghcr.io/ctsite/icloud-vault@{d}")).is_some());
        assert!(allowed_image(&format!("docker.io/ctsite/icloud-vault@{d}")).is_some());
        assert!(allowed_image("ghcr.io/ctsite/icloud-vault:1.4.0").is_none());
        assert!(allowed_image(&format!("ghcr.io/evil/icloud-vault@{d}")).is_none());
        assert!(allowed_image(&format!("ghcr.io/ctsite/icloud-vault@sha256:{}", "A".repeat(64))).is_none());
        assert!(allowed_image("ghcr.io/ctsite/icloud-vault@sha256:abc").is_none());
        assert_eq!(reference_string(REPOSITORY, "0.1.0"), "ghcr.io/ctsite/icloud-vault:0.1.0");
        assert_eq!(reference_string(REPOSITORY, &d), format!("ghcr.io/ctsite/icloud-vault@{d}"));
    }
}
