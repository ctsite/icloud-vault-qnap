//! This package's own upgrade (docs/api.md, "This package") and "upgrade everything".
//!
//! The worker of a `package_upgrade` runs from a copy of this program in `run/` (QTS's installer replaces the
//! program in the package's folder while the worker waits for it). It downloads the release's file over HTTPS,
//! compares its SHA-256 with the published one, and hands it to QTS's installer. When the installer returns, the job
//! is left with `reload` running: the new manager, the first time it runs, closes it, and starts the plan's next step.

use crate::curl::{self, Request};
use crate::jobs::{self, Ctx, Failure, JobFile, NewJob, PlanRef};
use crate::semver::in_range;
use crate::service;
use crate::store::Store;
use crate::tasks::Fin;
use crate::updates;
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::time::Duration;

/// About how long QTS takes to install the package.
const INSTALL_SECONDS: u64 = 20;

/// `state/plan.json`: "upgrade everything".
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    pub id: String,
    pub steps: Vec<String>,
    pub to: PlanTo,
    /// The job of step 1 (this package).
    pub first: String,
    /// The job of step 2 (the service), once started.
    pub second: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanTo {
    pub package: String,
    pub service: String,
}

fn failure(reason: &str) -> Fin {
    Fin { status: "failed", result: None, failure: Some(Failure::new(reason)) }
}

fn sha256_file(path: &std::path::Path) -> std::io::Result<String> {
    let mut f = util::open_nofollow(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(util::hex(&h.finalize()))
}

/// The installer: QTS's own (`sh <file>.qpkg`, as App Center's manual install), or a stand-in in the tests.
fn installer(file: &std::path::Path) -> Option<(i32, Vec<u8>)> {
    let limit = Duration::from_secs(600);
    match util::test_env("ICVQ_TEST_INSTALLER") {
        Some(p) => crate::sys::run(std::path::Path::new(&p), &[&file.to_string_lossy()], limit),
        None => crate::sys::run(std::path::Path::new("/bin/sh"), &[&file.to_string_lossy()], limit),
    }
}

/// The worker of a `package_upgrade`.
pub fn run(ctx: &mut Ctx) -> Fin {
    let p = ctx.file.params.clone();
    let (to, file, url, sha, size) = (
        ctx.file.job.to.clone().unwrap_or_default(),
        p["fileName"].as_str().unwrap_or("").to_string(),
        p["url"].as_str().unwrap_or("").to_string(),
        p["sha256"].as_str().unwrap_or("").to_ascii_lowercase(),
        p["sizeBytes"].as_u64().unwrap_or(0),
    );
    ctx.log(msg!("Upgrading this package: {from} → {to}", from = crate::version(), to = &to));
    if let Some(next) = ctx.file.job.plan.as_ref().and_then(|p| p.next.clone()) {
        ctx.log(msg!(
            "Next: upgrading the service to {version} once the package is installed",
            version = next["to"].as_str().unwrap_or("")
        ));
    }
    if file.is_empty() || file.contains('/') || !updates::download_allowed(&url) || sha.len() != 64 {
        return failure("unknown");
    }

    // Download.
    ctx.step("download", "running");
    ctx.detail("download", Some(msg!("{fileName}, {sizeBytes}", fileName = &file, sizeBytes = size)));
    ctx.log(msg!("Downloading {fileName}", fileName = &file));
    let part = ctx.store.run_dir().join(format!("{file}.part"));
    let _ = std::fs::remove_file(&part);
    let answer = {
        let part_c = part.clone();
        let mut last = 0u64;
        let scratch = ctx.store.run_dir();
        curl::send(&Request { url: &url, headers: Vec::new(), timeout: Duration::from_secs(600), output: Some(&part) }, &scratch, || {
            let got = std::fs::metadata(&part_c).map(|m| m.len()).unwrap_or(0);
            if got != last {
                last = got;
                let pct = (got * 100).checked_div(size).map(|p| p.min(99) as u8);
                ctx.progress("download", pct, Some(msg!("{doneBytes} of {totalBytes}", doneBytes = got, totalBytes = size)), false);
            }
        })
    };
    if answer.status != 200 {
        let error = if answer.error.is_empty() { format!("HTTP {}", answer.status) } else { answer.error.clone() };
        ctx.log(msg!("Could not download: {error}", error = &error));
        ctx.step("download", "failed");
        let _ = std::fs::remove_file(&part);
        if error.to_ascii_lowercase().contains("no space") || error.contains("Failure writing output") {
            return Fin {
                status: "failed",
                result: None,
                failure: Some(Failure { free_bytes: crate::sys::free_bytes(&ctx.store.run_dir()), ..Failure::new("disk_full") }),
            };
        }
        return failure("download_failed");
    }
    let got = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    ctx.log(msg!("Downloaded {sizeBytes}", sizeBytes = got));
    ctx.step("download", "done");

    // Check the file.
    ctx.step("verify", "running");
    let actual = sha256_file(&part).unwrap_or_default();
    if actual != sha {
        ctx.log(msg!("SHA-256 does not match: expected {expected}, got {actual}", expected = &sha, actual = &actual));
        ctx.step("verify", "failed");
        let _ = std::fs::remove_file(&part);
        return failure("checksum_mismatch");
    }
    ctx.log(msg!("SHA-256 matches the published checksum"));
    ctx.detail("verify", Some(msg!("SHA-256 matches the one published on GitHub: {sha256}", sha256 = &sha)));
    ctx.step("verify", "done");
    let pkg = ctx.store.run_dir().join(&file);
    let _ = std::fs::remove_file(&pkg);
    if std::fs::rename(&part, &pkg).is_err() {
        return failure("unknown");
    }

    // Install: QTS's installer stops the package, replaces it and starts it again.
    ctx.step("install", "running");
    ctx.detail("install", Some(msg!("QTS installs it, about {seconds} seconds", seconds = INSTALL_SECONDS)));
    ctx.log(msg!("Handing the package to QTS"));
    let outcome = installer(&pkg);
    let _ = std::fs::remove_file(&pkg);
    let (code, output) = outcome.unwrap_or((-1, b"the installer did not finish".to_vec()));
    if code != 0 {
        let text = String::from_utf8_lossy(&output).to_string();
        let error = text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().chars().take(300).collect::<String>();
        let error = if error.is_empty() { format!("exit code {code}") } else { error };
        ctx.log(msg!("QTS refused the package: {error}", error = &error));
        ctx.step("install", "failed");
        let reason = if text.to_ascii_lowercase().contains("signature") { "signature_refused" } else { "install_failed" };
        restart_service_script();
        drop_plan(ctx.store, ctx.file.job.plan.as_ref());
        return Fin {
            status: "failed",
            result: None,
            failure: Some(Failure::new(reason).with_detail(msg!("Something went wrong on the NAS: {error}", error = &error))),
        };
    }
    ctx.log(msg!("QTS installed version {version}", version = &to));
    // The new manager may have closed the job already (it starts while the installer runs).
    let now = jobs::load(ctx.store, &ctx.file.job.id);
    if now.as_ref().is_some_and(|j| jobs::is_final(&j.job.status)) {
        return Fin { status: "handed_over", result: None, failure: None };
    }
    ctx.step("install", "done");
    ctx.step("reload", "running");
    Fin { status: "handed_over", result: None, failure: None }
}

/// After a failed install the package may be stopped: its service script publishes the page again.
fn restart_service_script() {
    if util::test_env("ICVQ_TEST_INSTALLER").is_some() {
        return;
    }
    if let Some(root) = crate::sys::install_root() {
        let script = root.join("IcloudVault.sh");
        if script.is_file() {
            let _ = crate::sys::run(std::path::Path::new("/bin/sh"), &[&script.to_string_lossy(), "start"], Duration::from_secs(60));
        }
    }
}

/// Closes a package upgrade that this version of the manager is the result of. Returns whether it did.
pub fn finish_installed(store: &Store, jf: &mut JobFile) -> bool {
    if jf.job.kind != "package_upgrade" || jobs::is_final(&jf.job.status) || jf.job.to.as_deref() != Some(crate::version().as_str()) {
        return false;
    }
    let past_verify = jf.job.steps.iter().any(|s| (s.key == "install" || s.key == "reload") && s.status != "pending");
    if !past_verify {
        return false;
    }
    for s in jf.job.steps.iter_mut() {
        if s.key == "install" || s.key == "reload" {
            s.status = "done".into();
            s.progress = None;
        }
    }
    jf.job.status = "succeeded".into();
    jf.job.result = Some(json!({ "version": crate::version() }));
    jf.job.finished_at = Some(util::now_rfc3339());
    if let Some(p) = jf.job.plan.as_mut() {
        p.next = None;
    }
    let _ = jobs::save(store, jf);
    true
}

fn drop_plan(store: &Store, plan: Option<&PlanRef>) {
    if let Some(p) = plan
        && store.read::<Plan>("plan").is_some_and(|pl| pl.id == p.id)
    {
        store.remove("plan");
    }
}

/// Starts the plan's step 2 when step 1 is over and this is the new manager. Needs the lock to be free.
pub fn continue_plan(store: &Store) {
    let Some(plan) = store.read::<Plan>("plan") else { return };
    if plan.second.is_some() {
        store.remove("plan");
        return;
    }
    let Some(first) = jobs::load_checked(store, &plan.first) else {
        store.remove("plan");
        return;
    };
    if !jobs::is_final(&first.job.status) {
        return;
    }
    if first.job.status != "succeeded" {
        store.remove("plan");
        return;
    }
    let Ok(Some(lock)) = jobs::try_lock(store, Duration::ZERO) else { return };
    let cache = updates::cached(store);
    let release = cache.service_releases.iter().find(|r| r.version == plan.to.service).cloned();
    let d = crate::docker::Docker::from_env();
    let installed = service::managed(&d, crate::config::name()).ok().flatten();
    let from = installed.as_ref().map(service::version_of);
    let dhcp = installed.as_ref().and_then(crate::config::config_of).is_some_and(|c| c.network.dhcp());
    let (Some(release), Some(from)) = (release, from) else {
        store.remove("plan");
        return;
    };
    let mut lock = lock;
    lock.set_holder("");
    let id = jobs::new_id(store);
    let supported = in_range(service::SUPPORTED_IMAGES, &release.version);
    let launched = jobs::launch(
        store,
        lock,
        NewJob {
            id: id.clone(),
            kind: "upgrade".into(),
            origin: "page".into(),
            from: Some(from),
            to: Some(release.version.clone()),
            plan: Some(PlanRef { id: plan.id.clone(), step: 2, of: 2, next: None }),
            params: json!({ "image": if supported { release.image.clone() } else { String::new() } }),
            address: dhcp,
            ports: None,
        },
    );
    let mut plan = plan;
    plan.second = Some(id);
    if launched.is_ok() {
        store.remove("plan");
    } else {
        let _ = store.write("plan", &plan);
    }
}

/// `resume`, run by the package's service script when QTS starts the package: closes a package upgrade that installed
/// this version and starts the plan's next step. It waits (detached) for the worker of the old version to exit.
pub fn resume(store: &Store) -> i32 {
    match jobs::spawn_detached(store, &["resume-wait"]) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("icloud-vault-manager: {e}");
            1
        }
    }
}

pub fn resume_wait(store: &Store) -> i32 {
    // The old worker holds the lock until QTS's installer has returned to it.
    let Some(lock) = jobs::wait_lock(store, Duration::from_secs(600)) else { return 1 };
    drop(lock);
    for j in jobs::list(store, false) {
        let _ = jobs::load_checked(store, &j.id);
    }
    continue_plan(store);
    0
}

pub fn value_of(r: &updates::PackageRelease) -> Value {
    json!({ "fileName": r.file_name, "url": r.url, "sha256": r.sha256, "sizeBytes": r.size_bytes })
}
