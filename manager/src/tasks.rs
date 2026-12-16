//! What the background worker does for each kind of job (docs/api.md, "Job" and "Upgrades").
//!
//! The one primitive behind `apply`, `ports` and `upgrade` is recreate with rollback: the old container is stopped,
//! set to restart `no` (so it never starts at boot and fights for the port or the address) and renamed
//! `icloud-vault-previous`; the new one is created and started under the name and must pass its health check. When it
//! does not, the new one is removed, the database copy is put back if the new version changed the database's
//! structure, and the old container gets its name and restart policy back and is started again. Once an upgrade's
//! new container passed, the old one goes and so do the images of earlier versions; a failed one keeps both.
//!
//! A container with its own address joins a `qnet` network; with DHCP, Docker's start returns once the router has
//! given it an address (about 40 seconds), which is a step of its own.

use crate::config::{self, Config, Make, Network, STOP_TIMEOUT};
use crate::docker::{Docker, PullProgress};
use crate::jobs::{self, About, Ctx, Failure, Step};
use crate::msg::Msg;
use crate::net::{self, Probe};
use crate::service::{self, managed};
use crate::store::Store;
use crate::{dbfile, folders, sys, util};
use serde_json::{Value, json};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// How long a new container may take to pass its health check (page upgrades, installs, settings).
const HEALTH_LIMIT: u64 = 120;
/// How long the router may take to give an address.
const ADDRESS_LIMIT: u64 = 90;
/// How long a change of ports the website asked for waits for its `proceed`.
const PROCEED_LIMIT: u64 = 60;

fn health_limit() -> u64 {
    util::test_number("ICVQ_TEST_HEALTH_LIMIT", HEALTH_LIMIT)
}

fn address_limit() -> u64 {
    util::test_number("ICVQ_TEST_ADDRESS_LIMIT", ADDRESS_LIMIT)
}

/// The pause between two looks at a container.
fn tick() -> Duration {
    Duration::from_millis(util::test_number("ICVQ_TEST_TICK_MS", 1000))
}

/// How a job ended.
pub struct Fin {
    pub status: &'static str,
    pub result: Option<Value>,
    pub failure: Option<Failure>,
}

fn ok(result: Value) -> Fin {
    Fin { status: "succeeded", result: Some(result), failure: None }
}

fn failed(f: Failure) -> Fin {
    Fin { status: "failed", result: None, failure: Some(f) }
}

fn docker_failure(e: &str) -> Failure {
    Failure::new("docker_error").with_detail(msg!("Docker reported an error: {error}", error = e))
}

/// The worker's entry: `job-run <id>`.
pub fn worker(id: &str) -> i32 {
    let store = Store::open();
    let Some(file) = jobs::load(&store, id) else {
        eprintln!("icloud-vault-manager: no job {id}");
        return 1;
    };
    let Some(_lock) = jobs::worker_lock(&store) else {
        eprintln!("icloud-vault-manager: the job {id} does not hold the lock");
        return 1;
    };
    if jobs::is_final(&file.job.status) {
        return 0;
    }
    let d = Docker::from_env();
    let mut ctx = Ctx::new(&store, file);
    let kind = ctx.file.job.kind.clone();
    let fin = match kind.as_str() {
        "install" => install(&mut ctx, &d),
        "apply" => apply(&mut ctx, &d),
        "ports" => ports(&mut ctx, &d),
        "upgrade" => upgrade(&mut ctx, &d),
        "package_upgrade" => crate::package::run(&mut ctx),
        "start" | "stop" | "restart" => simple(&mut ctx, &d, &kind),
        "remove" => remove(&mut ctx, &d),
        _ => failed(Failure::new("unknown")),
    };
    // A package upgrade that handed over to the new package ends there.
    if fin.status == "handed_over" {
        return 0;
    }
    ctx.finish(fin.status, fin.result, fin.failure);
    0
}

// ---------------------------------------------------------------------------------------------------------------
// Pieces

/// Pulls an image as step `step` (with progress in bytes); `Err` with the failure when it does not come.
fn pull(ctx: &mut Ctx, d: &Docker, step: &str, repository: &str, reference: &str) -> Result<(), Failure> {
    let image = service::reference_string(repository, reference);
    ctx.step(step, "running");
    ctx.protocol_step("download");
    ctx.log(msg!("Downloading {image}", image = &image));
    let started = Instant::now();
    let mut p = PullProgress::default();
    let result = d.pull(repository, reference, |m| {
        p.feed(m);
        let (done, total) = p.bytes();
        ctx.file.protocol.done_bytes = done;
        ctx.file.protocol.total_bytes = total;
        let detail = (total > 0).then(|| msg!("{doneBytes} of {totalBytes}", doneBytes = done, totalBytes = total));
        ctx.progress(step, p.percent(), detail, false);
    });
    match result {
        Ok(()) => {
            let (_, total) = p.bytes();
            let size = if total > 0 { total } else { d.inspect_image(&image).ok().flatten().and_then(|i| i["Size"].as_u64()).unwrap_or(0) };
            ctx.file.protocol.done_bytes = size;
            ctx.file.protocol.total_bytes = size;
            ctx.log(msg!("Downloaded {sizeBytes}", sizeBytes = size));
            ctx.detail(step, Some(msg!("{sizeBytes}, {seconds} seconds", sizeBytes = size, seconds = started.elapsed().as_secs())));
            ctx.step(step, "done");
            Ok(())
        }
        Err(e) => {
            let text = e.detail();
            ctx.log(msg!("Could not download: {error}", error = &text));
            ctx.step(step, "failed");
            if text.contains("no space left") {
                let root = d.info().ok().and_then(|i| i["DockerRootDir"].as_str().map(str::to_string)).unwrap_or_else(|| "/".into());
                let mut f = Failure::new("disk_full");
                f.free_bytes = sys::free_bytes(&sys::host(&root));
                return Err(f);
            }
            if matches!(e, crate::docker::DockerError::Unavailable(_)) {
                return Err(docker_failure(&text));
            }
            Err(Failure::new("download_failed"))
        }
    }
}

/// How a started container did.
enum Health {
    Passed(u64),
    TimedOut(u64),
    OutOfMemory,
    Exited(i64),
    Gone(String),
}

/// Waits up to `limit` seconds for container `id` to pass its health check, with the progress on step `step`.
fn wait_healthy(ctx: &mut Ctx, d: &Docker, id: &str, limit: u64, step: &str) -> Health {
    let started = Instant::now();
    let mut restarts: Option<i64> = None;
    loop {
        let i = match d.inspect(id) {
            Ok(Some(i)) => i,
            Ok(None) => return Health::Gone("the container is gone".into()),
            Err(e) => return Health::Gone(e.detail()),
        };
        let st = &i["State"];
        let count = i["RestartCount"].as_i64().unwrap_or(0);
        let first = *restarts.get_or_insert(count);
        if st["OOMKilled"].as_bool() == Some(true) {
            return Health::OutOfMemory;
        }
        // Docker started it again after it stopped (its restart policy), or it stopped.
        let stopped = st["Running"].as_bool() != Some(true) && matches!(st["Status"].as_str(), Some("exited" | "dead"));
        if count > first || st["Restarting"].as_bool() == Some(true) || stopped {
            return Health::Exited(st["ExitCode"].as_i64().unwrap_or(0));
        }
        let secs = started.elapsed().as_secs();
        match st["Health"]["Status"].as_str() {
            Some("healthy") => return Health::Passed(secs),
            // An image without a health check: running for ten seconds is the best there is.
            None if st["Running"].as_bool() == Some(true) && secs >= 10 => return Health::Passed(secs),
            _ => {}
        }
        if started.elapsed() >= Duration::from_secs(limit) {
            return Health::TimedOut(limit);
        }
        let pct = ((secs * 100) / limit.max(1)).min(99) as u8;
        ctx.progress(
            step,
            Some(pct),
            Some(msg!("Waiting for the health check, {seconds} / {limit} seconds", seconds = secs, limit = limit)),
            false,
        );
        std::thread::sleep(tick());
    }
}

/// The last lines a container wrote, as the log's raw entries.
fn last_output(ctx: &mut Ctx, d: &Docker, id: &str, heading: Msg) {
    let bytes = d.logs(id, Some(20), 1 << 20).unwrap_or_default();
    let lines: Vec<String> = String::from_utf8_lossy(&bytes)
        .lines()
        .map(|l| service::parse_line(l)["text"].as_str().unwrap_or("").to_string())
        .filter(|l| !l.trim().is_empty())
        .collect();
    if !lines.is_empty() {
        ctx.log(heading);
        ctx.raw(&lines.join("\n"));
    }
}

/// The failure of a health check that did not pass, logged.
fn health_failure(ctx: &mut Ctx, d: &Docker, id: &str, h: Health, new: bool) -> Failure {
    match h {
        Health::Passed(_) => Failure::new("unknown"),
        Health::TimedOut(s) => {
            ctx.log(msg!("Did not pass the health check within {seconds} seconds", seconds = s));
            last_output(ctx, d, id, if new { msg!("Last output of the new container:") } else { msg!("Last output of the container:") });
            Failure { seconds: Some(s), ..Failure::new("health_timeout") }
        }
        Health::OutOfMemory => {
            ctx.log(msg!("The new container stopped: out of memory"));
            last_output(ctx, d, id, msg!("Last output of the new container:"));
            Failure { free_bytes: sys::available_memory(), ..Failure::new("out_of_memory") }
        }
        Health::Exited(code) => {
            if new {
                ctx.log(msg!("The new container stopped with exit code {exitCode}", exitCode = code));
                last_output(ctx, d, id, msg!("Last output of the new container:"));
            } else {
                ctx.log(msg!("The container stopped with exit code {exitCode}", exitCode = code));
                last_output(ctx, d, id, msg!("Last output of the container:"));
            }
            Failure { exit_code: Some(code), ..Failure::new("exited") }
        }
        Health::Gone(e) => docker_failure(&e),
    }
}

/// What makes the next container: the secret and limits of the one it replaces.
fn token_of(old: Option<&Value>) -> Result<String, Failure> {
    if let Some(t) = old.and_then(|i| config::env_of(i, "ICV_QPKG_TOKEN")).filter(|t| t.len() >= 32) {
        return Ok(t);
    }
    config::new_token()
        .map_err(|e| Failure::new("unknown").with_detail(msg!("Something went wrong on the NAS: {error}", error = e.to_string())))
}

/// The `qnet` network a container with its own address joins: one that fits, or one made now. `None` for the NAS's
/// address.
fn ensure_network(ctx: &mut Ctx, d: &Docker, n: &Network) -> Result<Option<String>, Failure> {
    if !n.own() {
        return Ok(None);
    }
    let ifaces = net::interfaces();
    let Some(on) = ifaces.iter().find(|i| i.iface == n.iface) else {
        ctx.log(config::network_gone(&n.iface));
        return Err(Failure::new("network_missing").about(About { network: Some(n.iface.clone()), ..About::default() }));
    };
    let networks = d.networks().map_err(|e| docker_failure(&e.detail()))?;
    if let Some(name) = net::pick_network(&networks, n.dhcp(), &on.iface, on.subnet.as_deref()) {
        ctx.log(msg!("Using the network {name} ({network})", name = &name, network = &on.name));
        return Ok(Some(name));
    }
    let (name, body) = net::network_body(n.dhcp(), on);
    d.create_network(&body).map_err(|e| docker_failure(&e.detail()))?;
    ctx.log(msg!("Created the network {name} ({network})", name = &name, network = &on.name));
    Ok(Some(name))
}

/// A fixed address that another container or a device on the network has now: the failure, logged.
fn address_taken(ctx: &mut Ctx, d: &Docker, n: &Network) -> Option<Failure> {
    if !n.own() || n.dhcp() {
        return None;
    }
    let live = service::Live::new(d);
    let taken = |mac: Option<String>| Failure::new("address_in_use").about(About { address: Some(n.ip.clone()), mac, ..About::default() });
    if let Some(name) = net::address_user(&n.ip, &config::World::addresses(&live), &[]) {
        ctx.log(msg!("The container {name} already uses {address}", name = name, address = &n.ip));
        return Some(Failure { detail: Some(Box::new(net::used_by_container(name))), ..taken(None) });
    }
    let on = net::interfaces().into_iter().find(|i| i.iface == n.iface)?;
    match net::probe(&on, &n.ip) {
        Probe::Answered(mac) if !service::own_macs(ctx.store, d).contains(&mac) => {
            ctx.log(msg!("A device answers at {address} (MAC address {mac})", address = &n.ip, mac = &mac));
            Some(taken(Some(mac)))
        }
        Probe::Unknown => {
            ctx.log(msg!("Could not ask whether a device uses {address}; going on", address = &n.ip));
            None
        }
        _ => {
            ctx.log(msg!("No device answers at {address}", address = &n.ip));
            None
        }
    }
}

/// Why Docker did not create or start a container: a port or an address in use is told apart.
fn start_failure(n: &Network, e: String) -> Failure {
    let lower = e.to_ascii_lowercase();
    if n.own() {
        if lower.contains("address already in use") || lower.contains("address is already") || lower.contains("in use") {
            return Failure::new("address_in_use")
                .about(About { address: Some(n.ip.clone()).filter(|a| !a.is_empty()), ..About::default() })
                .with_detail(msg!("Docker reported an error: {error}", error = &e));
        }
        if n.dhcp() && (lower.contains("dhcp") || lower.contains("lease") || lower.contains("timeout") || lower.contains("timed out")) {
            return Failure::new("address_timeout").with_detail(msg!("Docker reported an error: {error}", error = &e));
        }
    } else if lower.contains("port is already allocated") || lower.contains("address already in use") {
        let port =
            [n.public_ports().0, n.public_ports().1].into_iter().find(|p| e.contains(&format!(":{p} ")) || e.contains(&format!(":{p}:")));
        return Failure::new("port_in_use")
            .about(About { port, ..About::default() })
            .with_detail(msg!("Docker reported an error: {error}", error = &e));
    }
    docker_failure(&e)
}

/// Starts container `id`. With DHCP (`address`), the start waits for the router, shown on step `address`; after
/// `address_limit()` seconds without an answer the start fails.
fn start(ctx: &mut Ctx, d: &Docker, id: &str, n: &Network, address: bool) -> Result<(), Failure> {
    if !address {
        return d.start(id).map_err(|e| start_failure(n, e.detail()));
    }
    ctx.step("address", "running");
    ctx.log(msg!("Started the container; waiting for the router to give an address"));
    let (tx, rx) = mpsc::channel();
    let (docker, key) = (d.clone(), id.to_string());
    std::thread::spawn(move || {
        let _ = tx.send(docker.start(&key));
    });
    let began = Instant::now();
    let limit = address_limit();
    loop {
        match rx.recv_timeout(tick()) {
            Ok(Ok(())) => break,
            Ok(Err(e)) => {
                ctx.step("address", "failed");
                return Err(start_failure(n, e.detail()));
            }
            Err(_) => {}
        }
        let secs = began.elapsed().as_secs();
        if secs >= limit {
            ctx.log(msg!("The router gave no address within {seconds} seconds", seconds = limit));
            ctx.detail("address", Some(msg!("The router gave no address within {seconds} seconds", seconds = limit)));
            ctx.step("address", "failed");
            return Err(Failure { seconds: Some(limit), ..Failure::new("address_timeout") });
        }
        let pct = ((secs * 100) / 40).min(95) as u8;
        ctx.progress("address", Some(pct), Some(msg!("Usually about 40 seconds; waited {seconds} so far", seconds = secs)), false);
    }
    let got = d.inspect(id).ok().flatten().and_then(|i| service::own_address(&i)).unwrap_or_default();
    ctx.log(msg!("The router gave {address}", address = &got));
    ctx.detail("address", Some(msg!("The router gave {address}", address = &got)));
    ctx.step("address", "done");
    Ok(())
}

/// Whether the job has a step `key`.
fn has_step(ctx: &Ctx, key: &str) -> bool {
    ctx.file.job.steps.iter().any(|s| s.key == key)
}

// ---------------------------------------------------------------------------------------------------------------
// install

fn install(ctx: &mut Ctx, d: &Docker) -> Fin {
    let Ok(config) = serde_json::from_value::<Config>(ctx.file.params["config"].clone()) else { return failed(Failure::new("unknown")) };
    // The version and image chosen when the install was asked for (a job without them pulls the built-in version).
    let version = ctx.file.params["version"].as_str().unwrap_or(service::DEFAULT_IMAGE).to_string();
    let Some((repo, reference)) = (match ctx.file.params["image"].as_str() {
        Some(image) => service::install_reference(image),
        None => Some(service::default_reference()),
    }) else {
        return failed(Failure::new("unknown"));
    };
    // `ran`: the container started, so this version may have written to the data folder.
    let fail = |ctx: &mut Ctx, f: Failure, ran: bool| {
        service::set_previous(ctx.store, &config, "failed", ran.then_some(version.as_str()));
        failed(f)
    };

    ctx.step("folders", "running");
    ctx.log(msg!("Installing Vault for iCloud {version}", version = &version));
    match folders::prepare(&config) {
        Ok(created) => {
            for p in &created {
                ctx.log(msg!("Created the folder {path}", path = p));
            }
            let detail =
                if created.is_empty() { msg!("Folders are ready") } else { msg!("Created {count} folders", count = created.len()) };
            ctx.detail("folders", Some(detail));
            ctx.step("folders", "done");
        }
        Err((path, e)) => {
            let error = format!("{path}: {e}");
            ctx.log(msg!("Something went wrong on the NAS: {error}", error = &error));
            ctx.step("folders", "failed");
            return fail(
                ctx,
                Failure::new("folder_unwritable").with_detail(msg!("Something went wrong on the NAS: {error}", error = &error)),
                false,
            );
        }
    }

    if let Err(f) = pull(ctx, d, "download", &repo, &reference) {
        return fail(ctx, f, false);
    }

    ctx.step("create", "running");
    let n = config.network.clone();
    let network = match ensure_network(ctx, d, &n) {
        Ok(v) => v,
        Err(f) => {
            ctx.step("create", "failed");
            return fail(ctx, f, false);
        }
    };
    if let Some(f) = address_taken(ctx, d, &n) {
        ctx.step("create", "failed");
        return fail(ctx, f, false);
    }
    let token = match token_of(None) {
        Ok(t) => t,
        Err(f) => return fail(ctx, f, false),
    };
    let url = service::manager_url(ctx.store, d, &n);
    let image = service::reference_string(&repo, &reference);
    // The install's domain name is the one in effect from now on (none clears one a removed container had).
    let _ = service::save_domain(ctx.store, &config.network.domain);
    let body = config::create_body(&Make {
        config: &config,
        image: &image,
        token: &token,
        manager_url: &url,
        network: network.as_deref(),
        limits: None,
    });
    let id = match d.create(config::name(), &body) {
        Ok(id) => id,
        Err(e) => {
            let f = start_failure(&n, e.detail());
            if let Some(m) = &f.detail {
                ctx.log((**m).clone());
            }
            ctx.step("create", "failed");
            return fail(ctx, f, false);
        }
    };
    ctx.log(msg!("Created the container {name}", name = config::name()));
    if n.own() && !n.mac.is_empty() {
        ctx.detail("create", Some(msg!("On {network}, MAC address {mac}", network = network_name(&n), mac = &n.mac)));
    }
    let address = has_step(ctx, "address") && n.dhcp();
    if !address {
        if let Err(f) = start(ctx, d, &id, &n, false) {
            if let Some(m) = &f.detail {
                ctx.log((**m).clone());
            }
            ctx.step("create", "failed");
            let _ = d.remove(&id);
            return fail(ctx, f, false);
        }
        ctx.step("create", "done");
    } else {
        ctx.step("create", "done");
        if let Err(f) = start(ctx, d, &id, &n, true) {
            removed_unstarted(ctx, d, &id);
            return fail(ctx, f, false);
        }
    }

    ctx.step("verify", "running");
    if !address {
        ctx.log(msg!("Started the container; waiting for its health check"));
    }
    match wait_healthy(ctx, d, &id, health_limit(), "verify") {
        Health::Passed(s) => {
            ctx.log(msg!("Passed the health check"));
            ctx.detail("verify", Some(msg!("Passed the health check in {seconds} seconds", seconds = s)));
            ctx.step("verify", "done");
            ctx.log(msg!("Done"));
            ctx.store.remove("previous");
            service::forget_address(ctx.store);
            ok(json!({ "version": version }))
        }
        h => {
            let timed_out = matches!(h, Health::TimedOut(_));
            let f = health_failure(ctx, d, &id, h, false);
            if timed_out {
                ctx.detail(
                    "verify",
                    Some(msg!("Did not pass the health check within {seconds} seconds", seconds = f.seconds.unwrap_or(0))),
                );
            }
            ctx.step("verify", "failed");
            // A failed install removes the container it made; the image and the folders stay.
            removed_unstarted(ctx, d, &id);
            fail(ctx, f, true)
        }
    }
}

/// The name of an own address's network as people know it.
fn network_name(n: &Network) -> String {
    net::interfaces().into_iter().find(|i| i.iface == n.iface).map(|i| i.name).unwrap_or_else(|| n.iface.clone())
}

/// A failed install removes the container it made, as a step of its own.
fn removed_unstarted(ctx: &mut Ctx, d: &Docker, id: &str) {
    let _ = d.remove(id);
    ctx.log(msg!("Removed the container that did not start"));
    let mut step = Step {
        key: "remove".into(),
        label: msg!("Remove the container that did not start"),
        status: "done".into(),
        detail: None,
        progress: None,
    };
    step.detail = Some(msg!("The folders and the downloaded Vault for iCloud stay"));
    match ctx.file.job.steps.iter().position(|s| s.status == "pending") {
        Some(i) => {
            let key = ctx.file.job.steps[i].key.clone();
            ctx.replace_rest(&key, step);
        }
        None => {
            ctx.file.job.steps.push(step);
            ctx.save();
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Recreate with rollback (apply, ports, upgrade)

/// The container being replaced, as it was.
struct Saved {
    id: String,
    restart: String,
    running: bool,
    renamed: bool,
    /// Its network, for the start after a rollback (DHCP waits for the router).
    network: Network,
}

/// The old container as it was, to put it back.
fn saved_of(old: &Value) -> Saved {
    Saved {
        id: old["Id"].as_str().unwrap_or("").to_string(),
        restart: old["HostConfig"]["RestartPolicy"]["Name"].as_str().filter(|s| !s.is_empty()).unwrap_or("unless-stopped").to_string(),
        running: old["State"]["Running"].as_bool() == Some(true),
        renamed: false,
        network: config::config_of(old).map(|c| c.network).unwrap_or_else(|| Network::shared(8484, 8485)),
    }
}

/// Stops the old container, sets its restart policy to `no` and renames it `icloud-vault-previous`.
fn set_aside(ctx: &mut Ctx, d: &Docker, saved: &mut Saved) -> Result<(), Failure> {
    ctx.protocol_step("stop");
    let grace = ctx.file.params["stopTimeoutSeconds"].as_u64().map(|s| s as u32).unwrap_or(STOP_TIMEOUT);
    if saved.running {
        d.stop(&saved.id, grace).map_err(|e| docker_failure(&e.detail()))?;
    }
    d.set_restart(&saved.id, "no").map_err(|e| docker_failure(&e.detail()))?;
    if let Ok(Some(stale)) = d.find(config::previous_name())
        && stale.id != saved.id
    {
        let _ = d.remove(&stale.id);
    }
    ctx.file.protocol.stopped_at = Some(util::now_rfc3339());
    d.rename(&saved.id, config::previous_name()).map_err(|e| docker_failure(&e.detail()))?;
    saved.renamed = true;
    ctx.log(msg!("Stopped the old container and kept it as {name}", name = config::previous_name()));
    Ok(())
}

/// Puts the old container back: its name, its restart policy, running. Returns whether it passed its health check.
fn put_back(ctx: &mut Ctx, d: &Docker, saved: &Saved, step: &str) -> Result<u64, Failure> {
    if saved.renamed
        && let Err(e) = d.rename(&saved.id, config::name())
    {
        ctx.raw(&e.detail());
        return Err(docker_failure(&e.detail()));
    }
    let _ = d.set_restart(&saved.id, &saved.restart);
    if !saved.running {
        return Ok(0);
    }
    if let Err(e) = d.start(&saved.id) {
        ctx.raw(&e.detail());
        return Err(start_failure(&saved.network, e.detail()));
    }
    ctx.file.protocol.step = Some("rollback".into());
    match wait_healthy(ctx, d, &saved.id, health_limit(), step) {
        Health::Passed(s) => {
            ctx.file.protocol.restarted_at = Some(util::now_rfc3339());
            Ok(s)
        }
        h => Err(health_failure(ctx, d, &saved.id, h, false)),
    }
}

/// What kind of replace this is.
struct Replace<'a> {
    /// `apply`, `ports` or `upgrade`.
    kind: &'a str,
    config: Config,
    image: String,
    to: String,
    from: String,
    /// A page upgrade copies the database itself; the service's upgrade has its own copy (`request.json`).
    copy_db: bool,
}

/// The rollback step that replaces the steps that will not run.
fn rollback_step(r: &Replace) -> Step {
    let label = if r.kind == "upgrade" {
        msg!("Switch back to {version}", version = &r.from)
    } else {
        msg!("Switch back to the previous settings")
    };
    Step { key: "rollback".into(), label, status: "running".into(), detail: None, progress: None }
}

/// Recreates the container from `r`; the steps are `stop` (apply, ports), `create`, `address` (DHCP), `verify`,
/// `cleanup`. The new container gets the domain name in effect now (its host name and label), whatever `r` had.
fn replace(ctx: &mut Ctx, d: &Docker, old: Value, mut r: Replace) -> Fin {
    r.config.network.domain = service::domain(ctx.store, config::config_of(&old).as_ref());
    let create_step = "create";
    let n = r.config.network.clone();
    let separate_stop = r.kind != "upgrade";
    let first = if separate_stop { "stop" } else { "create" };
    ctx.step(first, "running");

    // Before anything changes: the network an own address joins, and a new fixed address nobody has.
    let before = config::config_of(&old);
    let network = match ensure_network(ctx, d, &n) {
        Ok(v) => v,
        Err(f) => {
            ctx.step(first, "failed");
            return failed(f);
        }
    };
    let new_address = before.as_ref().is_none_or(|b| !(b.network.own() && b.network.iface == n.iface && b.network.ip == n.ip));
    if new_address && let Some(f) = address_taken(ctx, d, &n) {
        ctx.step(first, "failed");
        return failed(f);
    }

    // Stop and set aside.
    let stopped_at = Instant::now();
    let mut saved = saved_of(&old);
    if let Err(f) = set_aside(ctx, d, &mut saved) {
        ctx.step(first, "failed");
        let _ = put_back(ctx, d, &saved, first);
        return failed(f);
    }
    if separate_stop {
        ctx.detail("stop", Some(msg!("Kept as {name}", name = config::previous_name())));
        ctx.step("stop", "done");
        ctx.step("create", "running");
    } else {
        ctx.detail("create", Some(msg!("Keeps the folders, network and run-as user")));
    }

    // The database copy.
    let data = sys::host(&r.config.folders.data);
    let backup = if r.copy_db {
        match dbfile::back_up(&data, &r.from) {
            Ok(Some((name, schema))) => {
                ctx.log(msg!("Copied the database to {fileName}", fileName = &name));
                Some((name, schema))
            }
            Ok(None) => None,
            Err(e) => {
                ctx.raw(&e.to_string());
                ctx.step(create_step, "failed");
                return roll_back(ctx, d, &r, &saved, None, None, Failure::new("unknown"));
            }
        }
    } else {
        service_backup(&data, &ctx.file.job.id)
    };

    // The new container.
    if r.kind == "apply"
        && let Err((path, e)) = folders::prepare(&r.config)
    {
        let error = format!("{path}: {e}");
        ctx.log(msg!("Something went wrong on the NAS: {error}", error = &error));
        ctx.step(create_step, "failed");
        let f = Failure::new("folder_unwritable").with_detail(msg!("Something went wrong on the NAS: {error}", error = &error));
        return roll_back(ctx, d, &r, &saved, None, backup, f);
    }
    ctx.protocol_step("start");
    let token = match token_of(Some(&old)) {
        Ok(t) => t,
        Err(f) => return roll_back(ctx, d, &r, &saved, None, backup, f),
    };
    let url = service::manager_url(ctx.store, d, &n);
    let body = config::create_body(&Make {
        config: &r.config,
        image: &r.image,
        token: &token,
        manager_url: &url,
        network: network.as_deref(),
        limits: Some(&old["HostConfig"]),
    });
    let address = has_step(ctx, "address") && n.dhcp();
    let id = match d.create(config::name(), &body) {
        Ok(id) => id,
        Err(e) => {
            let f = start_failure(&n, e.detail());
            if let Some(m) = &f.detail {
                ctx.log((**m).clone());
            }
            ctx.step(create_step, "failed");
            return roll_back(ctx, d, &r, &saved, None, backup, f);
        }
    };
    if r.kind == "upgrade" {
        ctx.log(msg!("Created the new container with the same settings ({version})", version = &r.to));
    } else {
        ctx.log(msg!("Created the container {name}", name = config::name()));
    }
    if r.kind == "ports" {
        ctx.detail("create", Some(msg!("Website {http}, HTTPS {https}", http = n.http_port, https = n.https_port)));
    }
    if !address && let Err(f) = start(ctx, d, &id, &n, false) {
        if let Some(m) = &f.detail {
            ctx.log((**m).clone());
        }
        ctx.step(create_step, "failed");
        return roll_back(ctx, d, &r, &saved, Some(&id), backup, f);
    }
    ctx.step(create_step, "done");
    if address && let Err(f) = start(ctx, d, &id, &n, true) {
        return roll_back(ctx, d, &r, &saved, Some(&id), backup, f);
    }

    // Make sure it works.
    ctx.step("verify", "running");
    ctx.protocol_step("verify");
    if !address {
        ctx.log(msg!("Started the new container; waiting for its health check"));
    }
    // The service's own limit for an upgrade it asked for (the tests' switch overrides both).
    let limit = util::test_env("ICVQ_TEST_HEALTH_LIMIT")
        .and_then(|v| v.parse().ok())
        .or(ctx.file.params["healthTimeoutSeconds"].as_u64())
        .unwrap_or(HEALTH_LIMIT);
    match wait_healthy(ctx, d, &id, limit, "verify") {
        Health::Passed(s) => {
            ctx.log(msg!("Passed the health check"));
            ctx.detail("verify", Some(msg!("Passed the health check in {seconds} seconds", seconds = s)));
            ctx.step("verify", "done");
        }
        h => {
            let timed_out = matches!(h, Health::TimedOut(_));
            let f = health_failure(ctx, d, &id, h, true);
            if timed_out {
                ctx.detail(
                    "verify",
                    Some(msg!("Did not pass the health check within {seconds} seconds", seconds = f.seconds.unwrap_or(0))),
                );
            }
            ctx.step("verify", "failed");
            return roll_back(ctx, d, &r, &saved, Some(&id), backup, f);
        }
    }
    let restarted = util::now_rfc3339();
    ctx.file.protocol.restarted_at = Some(restarted.clone());
    let downtime = stopped_at.elapsed().as_secs();

    // The old one goes, and after an upgrade the images of earlier versions.
    ctx.step("cleanup", "running");
    let _ = d.remove(&saved.id);
    ctx.log(msg!("Removed the old container {name}", name = config::previous_name()));
    if r.kind == "upgrade" {
        let running = d.inspect(&id).ok().flatten().and_then(|i| i["Image"].as_str().map(str::to_string)).unwrap_or_default();
        for version in service::remove_earlier_images(d, &running) {
            ctx.log(msg!("Removed the image of Vault for iCloud {version}", version = &version));
        }
    }
    ctx.step("cleanup", "done");
    ctx.log(msg!("Done"));
    match r.kind {
        "upgrade" => ok(json!({ "version": r.to, "restartedAt": restarted, "downtimeSeconds": downtime })),
        _ => {
            let changed = before.map(|b| b.changes(&r.config)).unwrap_or_else(|| vec!["network", "ports", "folders", "user"]);
            if changed.contains(&"network") {
                service::forget_address(ctx.store);
            }
            ok(json!({ "changed": changed, "restartedAt": restarted, "downtimeSeconds": downtime }))
        }
    }
}

/// The copy the service made before an upgrade it asked for (`upgrades/<id>/request.json`).
fn service_backup(data: &std::path::Path, id: &str) -> Option<(String, i64)> {
    let req = dbfile::read_request(data, id)?;
    let name = req["backup"]["fileName"].as_str()?.to_string();
    let schema = req["backup"]["schemaVersion"].as_i64()?;
    dbfile::valid_backup_name(&name).then_some((name, schema))
}

/// After a failure past `set_aside`: removes the new container, puts the database copy back when needed, and the old
/// container under its name.
fn roll_back(
    ctx: &mut Ctx,
    d: &Docker,
    r: &Replace,
    saved: &Saved,
    new_id: Option<&str>,
    backup: Option<(String, i64)>,
    mut f: Failure,
) -> Fin {
    let step = rollback_step(r);
    let next = ctx.file.job.steps.iter().position(|s| s.status == "pending").map(|i| ctx.file.job.steps[i].key.clone());
    match next {
        Some(k) => ctx.replace_rest(&k, step),
        None => {
            ctx.file.job.steps.push(step);
            ctx.save();
        }
    }
    ctx.protocol_step("rollback");
    if let Some(id) = new_id {
        let _ = d.remove(id);
    } else if let Ok(Some(stray)) = d.find(config::name())
        && stray.id != saved.id
    {
        let _ = d.remove(&stray.id);
    }
    ctx.log(msg!("Removed the new container and gave {name} its name back", name = config::previous_name()));
    if let Some((name, schema)) = &backup {
        let data = sys::host(&r.config.folders.data);
        match dbfile::restore_if_changed(&data, name, *schema, &r.to) {
            Ok(true) => ctx.log(msg!("Put the database copy back")),
            Ok(false) => {}
            Err(e) => ctx.raw(&e.to_string()),
        }
    }
    if r.kind == "upgrade" {
        f.previous = Some(r.from.clone());
    }
    match put_back(ctx, d, saved, "rollback") {
        Ok(_) => {
            if r.kind == "upgrade" {
                ctx.log(msg!("{version} passed its health check; switched back", version = &r.from));
                ctx.detail("rollback", Some(msg!("The previous container is back and passed its health check")));
            } else {
                ctx.log(msg!("The previous settings passed the health check; switched back"));
                ctx.detail("rollback", Some(msg!("The previous settings are back")));
            }
            ctx.step("rollback", "done");
            Fin { status: "rolled_back", result: None, failure: Some(f) }
        }
        Err(_) => {
            ctx.step("rollback", "failed");
            failed(f)
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// apply

fn apply(ctx: &mut Ctx, d: &Docker) -> Fin {
    let Ok(config) = serde_json::from_value::<Config>(ctx.file.params["config"].clone()) else { return failed(Failure::new("unknown")) };
    let old = match managed(d, config::name()) {
        Ok(Some(i)) => i,
        Ok(None) => return failed(Failure::new("unknown")),
        Err(e) => return failed(docker_failure(&e.detail())),
    };
    ctx.log(msg!("Applying the new settings"));
    let image = old["Config"]["Image"].as_str().unwrap_or("").to_string();
    let version = service::version_of(&old);
    let r = Replace { kind: "apply", config, image, to: version.clone(), from: version, copy_db: false };
    replace(ctx, d, old, r)
}

// ---------------------------------------------------------------------------------------------------------------
// ports (asked for by the website)

/// A change of ports the website asked for: waits for its `proceed` (60 seconds at most), checks the ports again
/// (step `check`) and recreates the container with them.
fn ports(ctx: &mut Ctx, d: &Docker) -> Fin {
    let (http, https) = (ctx.file.params["httpPort"].as_i64().unwrap_or(0), ctx.file.params["httpsPort"].as_i64().unwrap_or(0));
    ctx.log(msg!("Vault for iCloud asked for new ports: website {http}, HTTPS {https}", http = http, https = https));
    ctx.set_status("waiting");
    let limit = Duration::from_secs(util::test_number("ICVQ_TEST_PROCEED_LIMIT", PROCEED_LIMIT));
    let began = Instant::now();
    loop {
        if ctx.marked("proceed") {
            break;
        }
        if ctx.marked("cancel") || began.elapsed() >= limit {
            ctx.log(msg!("Vault for iCloud did not go on; nothing changed"));
            return Fin { status: "cancelled", result: None, failure: None };
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    ctx.set_status("running");
    ctx.log(msg!("Vault for iCloud paused its syncs; changing the ports"));

    ctx.step("check", "running");
    ctx.protocol_step("check");
    let old = match managed(d, config::name()) {
        Ok(Some(i)) => i,
        Ok(None) => return failed(Failure::new("unknown")),
        Err(e) => return failed(docker_failure(&e.detail())),
    };
    let Some(current) = config::config_of(&old) else { return failed(Failure::new("unknown")) };
    let checked = crate::protocol::check_ports(&service::Live::new(d), &current.network, http, https);
    if let Some((field, problem)) = checked.problems.iter().next() {
        let port = if field == "httpPort" { http } else { https };
        ctx.log(msg!("Checked {port}: it is in use", port = port));
        let f = Failure::new("port_in_use").about(About {
            port: u16::try_from(port).ok(),
            field: Some(field.clone()),
            by: problem["by"].as_str().map(str::to_string),
            name: problem["name"].as_str().map(str::to_string),
            ..About::default()
        });
        ctx.step("check", "failed");
        return failed(f);
    }
    let to = checked.network;
    let (was_http, was_https) = current.network.public_ports();
    let (now_http, now_https) = to.public_ports();
    let fresh: Vec<u16> = [(now_http, was_http), (now_https, was_https)].into_iter().filter(|(n, w)| n != w).map(|(n, _)| n).collect();
    for p in &fresh {
        ctx.log(msg!("Checked {port}: free", port = *p));
    }
    let detail = match fresh.as_slice() {
        [] => msg!("The ports on the NAS stay as they are"),
        [p] => msg!("No program on the NAS uses {port}", port = *p),
        _ => msg!("No program on the NAS uses {port} or {other}", port = fresh[0], other = fresh[1]),
    };
    ctx.detail("check", Some(detail));
    ctx.step("check", "done");

    let mut config = current;
    config.network = to;
    let image = old["Config"]["Image"].as_str().unwrap_or("").to_string();
    let version = service::version_of(&old);
    let r = Replace { kind: "ports", config, image, to: version.clone(), from: version, copy_db: false };
    let fin = replace(ctx, d, old, r);
    // A port taken in the meantime, by the field it belongs to.
    match fin.failure {
        Some(mut f) if f.reason == "port_in_use" && f.about.field.is_none() => {
            f.about.field = f.about.port.map(|p| if p == now_http { "httpPort".to_string() } else { "httpsPort".to_string() });
            Fin { failure: Some(f), ..fin }
        }
        _ => fin,
    }
}

// ---------------------------------------------------------------------------------------------------------------
// upgrade

fn upgrade(ctx: &mut Ctx, d: &Docker) -> Fin {
    let origin = ctx.file.job.origin.clone();
    let from = ctx.file.job.from.clone().unwrap_or_default();
    let to = ctx.file.job.to.clone().unwrap_or_default();
    let image = ctx.file.params["image"].as_str().unwrap_or("").to_string();
    let Some((repo, digest)) = service::allowed_image(&image) else { return failed(Failure::new("unknown")) };
    if ctx.file.job.plan.as_ref().is_some_and(|p| p.step == 2) {
        ctx.log(msg!("Starting step 2: upgrading the service to {version}", version = &to));
    }
    if origin == "service" {
        ctx.log(msg!("Vault for iCloud asked to upgrade to {to}", to = &to));
    } else {
        ctx.log(msg!("Upgrading the service: {from} → {to}", from = &from, to = &to));
    }
    if let Err(f) = pull(ctx, d, "download", &repo, &digest) {
        let f = if f.reason == "disk_full" || f.reason == "docker_error" { f } else { Failure::new("download_failed") };
        return failed(f);
    }

    if origin == "service" {
        ctx.step("prepare", "running");
        ctx.detail("prepare", Some(msg!("Pausing syncs and backing up the database")));
        ctx.log(msg!("Waiting for Vault for iCloud to pause its syncs and back up its database"));
        ctx.file.protocol.step = None;
        ctx.set_status("waiting");
        // The service gives up after 30 minutes on its own; this waits a little longer for its cancel.
        let limit = Duration::from_secs(util::test_number("ICVQ_TEST_WAIT_LIMIT", 45 * 60));
        let started = Instant::now();
        loop {
            if ctx.marked("cancel") {
                ctx.log(msg!("Vault for iCloud cancelled the upgrade"));
                ctx.step("prepare", "done");
                return Fin { status: "cancelled", result: None, failure: None };
            }
            if ctx.marked("proceed") {
                break;
            }
            if started.elapsed() >= limit {
                ctx.step("prepare", "failed");
                return failed(Failure::new("unknown"));
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        ctx.log(msg!("Vault for iCloud is ready; replacing the container"));
        // The step first: a reader never sees the job running with the preparation still open.
        ctx.step("prepare", "done");
        ctx.set_status("running");
    }

    let old = match managed(d, config::name()) {
        Ok(Some(i)) => i,
        Ok(None) => return failed(Failure::new("unknown")),
        Err(e) => return failed(docker_failure(&e.detail())),
    };
    let Some(config) = config::config_of(&old) else { return failed(Failure::new("unknown")) };
    let r = Replace { kind: "upgrade", config, image: format!("{repo}@{digest}"), to, from, copy_db: origin != "service" };
    replace(ctx, d, old, r)
}

// ---------------------------------------------------------------------------------------------------------------
// start, stop, restart, remove

/// After a start: the container must keep running for a few seconds.
fn stays_up(d: &Docker, id: &str) -> Option<i64> {
    let checks = util::test_number("ICVQ_TEST_STAYS_UP", 5);
    for _ in 0..checks {
        std::thread::sleep(tick());
        let i = d.inspect(id).ok().flatten()?;
        if i["State"]["Running"].as_bool() != Some(true) {
            return Some(i["State"]["ExitCode"].as_i64().unwrap_or(0));
        }
    }
    None
}

fn simple(ctx: &mut Ctx, d: &Docker, kind: &str) -> Fin {
    let i = match managed(d, config::name()) {
        Ok(Some(i)) => i,
        Ok(None) => return failed(Failure::new("unknown")),
        Err(e) => return failed(docker_failure(&e.detail())),
    };
    let id = i["Id"].as_str().unwrap_or("").to_string();
    ctx.step(kind, "running");
    let r = match kind {
        "start" => d.start(&id),
        "stop" => d.stop(&id, STOP_TIMEOUT),
        _ => d.restart(&id, STOP_TIMEOUT),
    };
    if let Err(e) = r {
        ctx.log(msg!("Docker reported an error: {error}", error = e.detail()));
        ctx.step(kind, "failed");
        return failed(docker_failure(&e.detail()));
    }
    if kind != "stop"
        && let Some(code) = stays_up(d, &id)
    {
        ctx.log(msg!("The container stopped with exit code {exitCode}", exitCode = code));
        last_output(ctx, d, &id, msg!("Last output of the container:"));
        ctx.step(kind, "failed");
        return failed(Failure { exit_code: Some(code), ..Failure::new("exited") });
    }
    ctx.log(match kind {
        "start" => msg!("Started the container"),
        "stop" => msg!("Stopped the container"),
        _ => msg!("Restarted the container"),
    });
    ctx.step(kind, "done");
    ok(json!({}))
}

fn remove(ctx: &mut Ctx, d: &Docker) -> Fin {
    let i = match managed(d, config::name()) {
        Ok(Some(i)) => i,
        Ok(None) => return failed(Failure::new("unknown")),
        Err(e) => return failed(docker_failure(&e.detail())),
    };
    let id = i["Id"].as_str().unwrap_or("").to_string();
    ctx.step("stop", "running");
    if i["State"]["Running"].as_bool() == Some(true)
        && let Err(e) = d.stop(&id, STOP_TIMEOUT)
    {
        ctx.log(msg!("Docker reported an error: {error}", error = e.detail()));
        ctx.step("stop", "failed");
        return failed(docker_failure(&e.detail()));
    }
    ctx.log(msg!("Stopped the container"));
    ctx.step("stop", "done");
    ctx.step("remove", "running");
    if let Err(e) = d.remove(&id) {
        ctx.log(msg!("Docker reported an error: {error}", error = e.detail()));
        ctx.step("remove", "failed");
        return failed(docker_failure(&e.detail()));
    }
    if let Ok(Some(prev)) = managed(d, config::previous_name()) {
        let _ = d.remove(prev["Id"].as_str().unwrap_or(""));
    }
    if let Some(c) = config::config_of(&i) {
        service::set_previous(ctx.store, &service::with_domain(ctx.store, c), "removed", Some(&service::version_of(&i)));
    }
    // The settings kept for the next install carry the domain name.
    ctx.store.remove("domain");
    service::forget_address(ctx.store);
    ctx.log(msg!("Removed the container {name}; the folders were kept", name = config::name()));
    ctx.step("remove", "done");
    ok(json!({ "keptFolders": true }))
}
