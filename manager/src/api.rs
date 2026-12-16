//! The page's API (`/IcloudVault/api/v1`, docs/api.md "Endpoints"): routing and the endpoints' work.

use crate::config::{self, Config};
use crate::docker::Docker;
use crate::error::ApiError;
use crate::jobs::{self, NewJob, PlanRef};
use crate::net;
use crate::package::{self, Plan, PlanTo};
use crate::service::{self, managed};
use crate::store::Store;
use crate::{folders, rules, sys, updates, util};
use serde_json::{Value, json};

/// A request, after the CGI front has read it.
pub struct Req {
    pub method: String,
    /// The path below the API's base (`/service`, `/jobs/j1`).
    pub path: String,
    pub query: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Req {
    pub fn new(method: &str, path: &str, query: &str, body: Vec<u8>) -> Self {
        Req { method: method.to_ascii_uppercase(), path: path.to_string(), query: util::parse_query(query), body }
    }

    pub fn query(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    /// The body as JSON (an empty body is `{}`).
    pub fn json(&self) -> Result<Value, ApiError> {
        if self.body.iter().all(u8::is_ascii_whitespace) {
            return Ok(json!({}));
        }
        let v: Value = serde_json::from_slice(&self.body).map_err(|_| ApiError::bad_request())?;
        if !v.is_object() {
            return Err(ApiError::bad_request());
        }
        Ok(v)
    }

    fn config(&self) -> Result<Config, ApiError> {
        serde_json::from_value(self.json()?["config"].clone()).map_err(|_| ApiError::bad_request())
    }
}

/// An answer: JSON with a status, or a file.
pub enum Reply {
    Json(u16, Value),
    File { name: String, bytes: Vec<u8> },
}

fn ok(v: Value) -> Result<Reply, ApiError> {
    Ok(Reply::Json(200, v))
}

fn accepted(v: Value) -> Result<Reply, ApiError> {
    Ok(Reply::Json(202, v))
}

/// The known paths and their methods: a known path with another method is `405`, anything else `404`.
fn allowed(path: &str) -> Option<&'static [&'static str]> {
    let p: Vec<&str> = path.trim_matches('/').split('/').collect();
    Some(match p.as_slice() {
        ["session"]
        | ["service", "stats"]
        | ["service", "logs"]
        | ["service", "logs", "download"]
        | ["updates"]
        | ["jobs"]
        | ["jobs", _]
        | ["fs"]
        | ["networks"]
        | ["network", "mapping"]
        | ["nas", "users"] => &["GET"],
        ["service"] => &["GET", "POST", "DELETE"],
        ["service", "config"] | ["service", "domain"] => &["PUT"],
        ["service", "start"]
        | ["service", "stop"]
        | ["service", "restart"]
        | ["updates", "check"]
        | ["upgrades"]
        | ["fs", "mkdir"]
        | ["service", "address", "seen"]
        | ["check", "folders"]
        | ["check", "port"]
        | ["check", "ip"]
        | ["check", "domain"] => &["POST"],
        _ => return None,
    })
}

pub fn route(req: &Req, store: &Store, user: &str) -> Result<Reply, ApiError> {
    let Some(methods) = allowed(&req.path) else { return Err(ApiError::not_found()) };
    if !methods.contains(&req.method.as_str()) {
        return Err(ApiError::method_not_allowed());
    }
    let d = Docker::from_env();
    // "Upgrade everything": a step 2 that the new package did not start yet is started by any request.
    if store.read::<Plan>("plan").is_some() {
        package::continue_plan(store);
    }
    let p: Vec<&str> = req.path.trim_matches('/').split('/').collect();
    match (req.method.as_str(), p.as_slice()) {
        ("GET", ["session"]) => ok(session(user, &d)),
        ("GET", ["service"]) => ok(service::view(store, &d)?),
        ("GET", ["service", "stats"]) => ok(service::stats(&d)?),
        ("GET", ["service", "logs"]) => {
            let tail = req.query("tail").and_then(|t| t.parse::<usize>().ok()).unwrap_or(200).clamp(1, 2000);
            ok(service::logs(&d, tail, req.query("level") == Some("error"))?)
        }
        ("GET", ["service", "logs", "download"]) => {
            let (name, bytes) = service::log_file(&d)?;
            Ok(Reply::File { name, bytes })
        }
        ("POST", ["service"]) => install(req, store, &d),
        ("PUT", ["service", "config"]) => apply(req, store, &d),
        ("PUT", ["service", "domain"]) => save_domain(req, store, &d),
        ("POST", ["service", kind @ ("start" | "stop" | "restart")]) => simple(store, &d, kind),
        ("DELETE", ["service"]) => simple(store, &d, "remove"),
        ("GET", ["updates"]) => ok(updates::view(store, &current_version(store, &d))),
        ("POST", ["updates", "check"]) => {
            updates::check(store);
            if matches!(managed(&d, config::name()), Ok(None)) {
                updates::size_install(store);
            }
            ok(updates::view(store, &current_version(store, &d)))
        }
        ("POST", ["upgrades"]) => upgrades(req, store, &d),
        ("GET", ["jobs"]) => ok(json!({ "jobs": jobs::list(store, req.query("active") == Some("1")) })),
        ("GET", ["jobs", id]) => {
            let offset = req.query("offset").and_then(|o| o.parse().ok()).unwrap_or(0);
            jobs::view(store, id, offset).map(|v| Reply::Json(200, v)).ok_or_else(ApiError::not_found)
        }
        ("GET", ["fs"]) => ok(folders::list(req.query("path").unwrap_or(""))?),
        ("POST", ["fs", "mkdir"]) => ok(folders::mkdir(req.json()?["path"].as_str().unwrap_or(""))?),
        ("POST", ["service", "address", "seen"]) => ok(service::address_seen(store)),
        ("POST", ["check", "folders"]) => ok(rules::folder_notes(req.config()?)),
        ("POST", ["check", "port"]) => {
            let port = req.json()?["port"].as_i64().ok_or_else(ApiError::bad_request)?;
            ok(service::check_port(&d, port))
        }
        ("POST", ["check", "ip"]) => {
            let b = req.json()?;
            let (iface, ip) = (b["iface"].as_str().unwrap_or(""), b["ip"].as_str().unwrap_or(""));
            ok(service::check_ip(store, &d, iface, ip))
        }
        ("POST", ["check", "domain"]) => ok(service::check_domain(&d, &req.json()?)?),
        ("GET", ["networks"]) => ok(json!({ "networks": net::interfaces() })),
        ("GET", ["network", "mapping"]) => {
            let port = |k: &str| req.query(k).and_then(|v| v.parse::<u16>().ok()).filter(|p| *p > 0).ok_or_else(ApiError::bad_request);
            ok(service::mapping(&d, port("httpPort")?, port("httpsPort")?))
        }
        ("GET", ["nas", "users"]) => ok(json!({ "users": sys::users() })),
        _ => Err(ApiError::not_found()),
    }
}

fn session(user: &str, d: &Docker) -> Value {
    let docker = match d.version() {
        Ok(v) => json!({ "ok": true, "version": v["Version"].as_str(), "error": null }),
        Err(e) => json!({ "ok": false, "version": null, "error": msg!("Docker reported an error: {error}", error = e.detail()) }),
    };
    json!({
        "user": user,
        "manager": {
            "version": crate::version(),
            "arch": std::env::consts::ARCH,
            "protocol": crate::protocol::PROTOCOL,
            "supportedImages": service::SUPPORTED_IMAGES,
            "defaultImage": service::DEFAULT_IMAGE,
        },
        "nas": { "hostname": sys::hostname(), "timezone": sys::timezone() },
        "docker": docker,
    })
}

/// The version the service runs, or without a container the one an install would pull now.
fn current_version(store: &Store, d: &Docker) -> String {
    match managed(d, config::name()) {
        Ok(None) => updates::install_image(store).version,
        found => found
            .ok()
            .flatten()
            .map(|i| service::version_of(&i))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| service::DEFAULT_IMAGE.to_string()),
    }
}

fn conflict_none() -> ApiError {
    ApiError::new(409, "conflict", msg!("There is no container yet"))
}

fn install(req: &Req, store: &Store, d: &Docker) -> Result<Reply, ApiError> {
    let cfg = req.config()?;
    let shown = req.json()?["image"].as_str().map(str::to_string);
    d.version()?;
    if d.find(config::name())?.is_some() {
        return Err(ApiError::new(409, "conflict", msg!("The container already exists")));
    }
    let lock = jobs::lock_or_busy(store)?;
    let live = service::Live::new(d);
    let mac = service::remembered_mac(store, &live);
    let cfg = config::validate(cfg, &live, None, Some(mac))?;
    // What the install pulls is chosen here and fixed in the job's params. The reference the page showed is only
    // compared with it, never pulled.
    let pick = updates::install_image(store);
    if shown.is_some_and(|s| s != pick.image()) {
        return Err(ApiError::new(
            409,
            "image_changed",
            msg!("The version to install is now {version}. Check it, then install again.", version = &pick.version),
        )
        .with_details(json!({ "image": pick.view() })));
    }
    if let Some(m) = service::data_refusal(store, &cfg.folders.data, &pick) {
        return Err(ApiError::field("folders.data", m));
    }
    let mut job = NewJob::page(store, "install", json!({ "config": cfg, "version": pick.version, "image": pick.image() }));
    job.to = Some(pick.version.clone());
    job.address = cfg.network.dhcp();
    let jf = jobs::launch(store, lock, job)?;
    accepted(json!({ "jobId": jf.job.id }))
}

fn apply(req: &Req, store: &Store, d: &Docker) -> Result<Reply, ApiError> {
    let mut cfg = req.config()?;
    let Some(i) = managed(d, config::name())? else { return Err(conflict_none()) };
    let lock = jobs::lock_or_busy(store)?;
    let current = config::config_of(&i);
    // The domain name is saved on its own (`PUT /service/domain`), never applied: the one in effect goes on.
    cfg.network.domain = service::domain(store, current.as_ref());
    let live = service::Live::new(d);
    let mac = service::remembered_mac(store, &live);
    let cfg = config::validate(cfg, &live, current.as_ref(), Some(mac))?;
    if current.as_ref().is_some_and(|c| c.changes(&cfg).is_empty()) {
        return Err(ApiError::new(409, "no_changes", msg!("Nothing has changed")));
    }
    let mut job = NewJob::page(store, "apply", json!({ "config": cfg }));
    job.address = cfg.network.dhcp();
    let jf = jobs::launch(store, lock, job)?;
    accepted(json!({ "jobId": jf.job.id }))
}

/// `PUT /service/domain`: saves the domain name the page opens the website with, at once, without a job. The next
/// container made takes it as its host name.
fn save_domain(req: &Req, store: &Store, d: &Docker) -> Result<Reply, ApiError> {
    let Some(text) = req.json()?["domain"].as_str().map(str::to_string) else { return Err(ApiError::bad_request()) };
    if managed(d, config::name())?.is_none() {
        return Err(conflict_none());
    }
    let domain = net::normalize_domain(&text);
    if let Some(m) = net::domain_problem(&domain) {
        return Err(ApiError::field("domain", m));
    }
    service::save_domain(store, &domain).map_err(|e| ApiError::internal(&e.to_string()))?;
    ok(json!({ "domain": domain }))
}

fn simple(store: &Store, d: &Docker, kind: &str) -> Result<Reply, ApiError> {
    if managed(d, config::name())?.is_none() {
        return Err(conflict_none());
    }
    let lock = jobs::lock_or_busy(store)?;
    let jf = jobs::launch(store, lock, NewJob::page(store, kind, json!({})))?;
    accepted(json!({ "jobId": jf.job.id }))
}

fn upgrades(req: &Req, store: &Store, d: &Docker) -> Result<Reply, ApiError> {
    let target = req.json()?["target"].as_str().map(str::to_string).ok_or_else(ApiError::bad_request)?;
    if !matches!(target.as_str(), "service" | "package" | "all") {
        return Err(ApiError::bad_request());
    }
    let cache = updates::cached(store);
    let pkg = updates::package_download(&cache);
    let installed = managed(d, config::name())?;
    let current = installed.as_ref().map(service::version_of);
    let dhcp = installed.as_ref().and_then(config::config_of).is_some_and(|c| c.network.dhcp());
    let svc = current.as_ref().and_then(|c| updates::service_available(&cache, c));
    let no_update = || ApiError::new(409, "no_update", msg!("There is nothing to upgrade"));
    let lock = jobs::lock_or_busy(store)?;

    let start_service = |lock, plan: Option<PlanRef>| -> Result<String, ApiError> {
        let r = svc.clone().ok_or_else(no_update)?;
        let jf = jobs::launch(
            store,
            lock,
            NewJob {
                id: jobs::new_id(store),
                kind: "upgrade".into(),
                origin: "page".into(),
                from: current.clone(),
                to: Some(r.version.clone()),
                plan,
                params: json!({ "image": r.image }),
                address: dhcp,
                ports: None,
            },
        )?;
        Ok(jf.job.id)
    };
    let start_package = |lock, id: String, plan: Option<PlanRef>| -> Result<String, ApiError> {
        let r = pkg.clone().ok_or_else(no_update)?;
        let jf = jobs::launch(
            store,
            lock,
            NewJob {
                id,
                kind: "package_upgrade".into(),
                origin: "page".into(),
                from: Some(crate::version()),
                to: Some(r.version.clone()),
                plan,
                params: package::value_of(&r),
                address: false,
                ports: None,
            },
        )?;
        Ok(jf.job.id)
    };
    let too_old = |need: String| {
        ApiError::new(409, "package_too_old", msg!("Upgrade the package to {version} first", version = &need))
            .with_details(json!({ "requiredPackage": need }))
    };

    match target.as_str() {
        "service" => {
            let r = svc.clone().ok_or_else(no_update)?;
            if let Some(need) = updates::needs_package(&cache, &r) {
                return Err(too_old(need));
            }
            accepted(json!({ "jobId": start_service(lock, None)?, "planId": null }))
        }
        "package" => accepted(json!({ "jobId": start_package(lock, jobs::new_id(store), None)?, "planId": null })),
        _ => match (&pkg, &svc) {
            (Some(p), Some(s)) => {
                let plan_id = format!("p{}", util::now_millis());
                let next = json!({ "kind": "upgrade", "to": s.version });
                // The plan is written first: the new package may look for it as soon as it starts.
                let first = jobs::new_id(store);
                let plan = Plan {
                    id: plan_id.clone(),
                    steps: vec!["package_upgrade".into(), "upgrade".into()],
                    to: PlanTo { package: p.version.clone(), service: s.version.clone() },
                    first: first.clone(),
                    second: None,
                };
                store.write("plan", &plan)?;
                if let Err(e) = start_package(lock, first.clone(), Some(PlanRef { id: plan_id.clone(), step: 1, of: 2, next: Some(next) }))
                {
                    store.remove("plan");
                    return Err(e);
                }
                accepted(json!({ "jobId": first, "planId": plan_id }))
            }
            (Some(_), None) => accepted(json!({ "jobId": start_package(lock, jobs::new_id(store), None)?, "planId": null })),
            (None, Some(s)) => {
                if let Some(need) = updates::needs_package(&cache, s) {
                    return Err(too_old(need));
                }
                accepted(json!({ "jobId": start_service(lock, None)?, "planId": null }))
            }
            (None, None) => Err(no_update()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_paths_and_methods() {
        assert_eq!(allowed("/service"), Some(&["GET", "POST", "DELETE"][..]));
        assert_eq!(allowed("/service/config"), Some(&["PUT"][..]));
        assert_eq!(allowed("/service/domain"), Some(&["PUT"][..]));
        assert_eq!(allowed("/check/domain"), Some(&["POST"][..]));
        assert_eq!(allowed("/jobs/j1"), Some(&["GET"][..]));
        assert_eq!(allowed("/nope"), None);
        assert_eq!(allowed("/jobs/j1/x"), None);
    }
}
