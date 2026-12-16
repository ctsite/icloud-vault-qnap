//! The service's container as the page sees it: `GET /service`, its resource use, its log, the domain name the page
//! opens it with; the NAS around it (the ports, the addresses and MAC addresses of the other containers, the networks)
//! and the checks that ask about it.

use crate::config::{self, Config, LABEL_MANAGED, Mode, World};
use crate::docker::{self, Docker, Listed};
use crate::error::ApiError;
use crate::msg::Msg;
use crate::net::{self, Interface, Probe};
use crate::semver::Version;
use crate::store::Store;
use crate::sys::NasUser;
use crate::updates::{Fallback, InstallImage};
use crate::util;
use crate::{dbfile, jobs, sys};
use serde_json::{Value, json};
use std::cell::OnceCell;
use std::net::Ipv4Addr;
use std::time::Duration;

pub const REPOSITORY: &str = "ghcr.io/ctsite/icloud-vault";
/// The image repositories an upgrade may install, by digest.
pub const ALLOWED_REPOSITORIES: [&str; 2] = [REPOSITORY, "docker.io/ctsite/icloud-vault"];

/// The project's image repositories here: [`ALLOWED_REPOSITORIES`], or in a debug build only the loopback registry's
/// repository `ICVQ_IMAGE_REPOSITORY` names (`127.0.0.1:<port>/<path>` or `localhost:<port>/<path>`), so that the
/// tests pull, run and remove their own images and never the project's. A release build always has the two.
pub fn repositories() -> &'static [String] {
    static REPOSITORIES: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    REPOSITORIES.get_or_init(|| repositories_for(util::test_env("ICVQ_IMAGE_REPOSITORY")))
}

/// The repository a version is pulled from when it has no `Image:` line to go by (the built-in version).
pub fn repository() -> &'static str {
    &repositories()[0]
}

/// The repositories from the switch's value: the loopback registry's alone when it names one, else the project's.
fn repositories_for(switch: Option<String>) -> Vec<String> {
    match switch.filter(|r| loopback_repository(r)) {
        Some(r) => vec![r],
        None => ALLOWED_REPOSITORIES.iter().map(|r| r.to_string()).collect(),
    }
}

/// A repository of a registry on loopback: `127.0.0.1:<port>/<path>` or `localhost:<port>/<path>`, the path in lower
/// case, digits and `/._-`.
fn loopback_repository(repo: &str) -> bool {
    let Some((host, path)) = repo.split_once('/') else { return false };
    let Some((name, port)) = host.rsplit_once(':') else { return false };
    matches!(name, "127.0.0.1" | "localhost")
        && port.parse::<u16>().is_ok_and(|p| p > 0)
        && !path.is_empty()
        && !path.starts_with('/')
        && !path.ends_with('/')
        && path.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"/._-".contains(&b))
}

/// The version of the service this package installs, unless a build says otherwise (`ICVQ_DEFAULT_IMAGE`).
pub const DEFAULT_IMAGE: &str = match option_env!("ICVQ_DEFAULT_IMAGE") {
    Some(v) if !v.is_empty() => v,
    _ => "0.1.1",
};
/// The digest of that version's image, when the build knows it (`ICVQ_DEFAULT_DIGEST`, `sha256:…`).
pub const DEFAULT_DIGEST: Option<&str> = match option_env!("ICVQ_DEFAULT_DIGEST") {
    Some(v) if !v.is_empty() => Some(v),
    _ => None,
};
/// The image versions this package can run (`ICVQ_SUPPORTED_IMAGES`).
pub const SUPPORTED_IMAGES: &str = match option_env!("ICVQ_SUPPORTED_IMAGES") {
    Some(v) if !v.is_empty() => v,
    _ => ">=0.1.1, <0.2.0",
};

/// The built-in version's image, which an install pulls when GitHub can't be asked: by digest when the build pinned
/// one, else by tag.
pub fn default_reference() -> (String, String) {
    match DEFAULT_DIGEST {
        Some(d) => (repository().to_string(), d.to_string()),
        None => (repository().to_string(), DEFAULT_IMAGE.to_string()),
    }
}

pub fn reference_string(repository: &str, reference: &str) -> String {
    if reference.starts_with("sha256:") { format!("{repository}@{reference}") } else { format!("{repository}:{reference}") }
}

/// The image an install job pulls, from its params: one of the project's by digest, or the built-in version's.
pub fn install_reference(image: &str) -> Option<(String, String)> {
    if let Some(r) = allowed_image(image) {
        return Some(r);
    }
    let (repository, reference) = default_reference();
    (image == reference_string(&repository, &reference)).then_some((repository, reference))
}

/// An image by digest of the project's repositories (`ghcr.io/ctsite/icloud-vault@sha256:<64 hex>`): the repository
/// and the digest.
pub fn allowed_image(image: &str) -> Option<(String, String)> {
    let (repo, digest) = image.split_once('@')?;
    let hex = digest.strip_prefix("sha256:")?;
    if !repositories().iter().any(|r| r == repo)
        || hex.len() != 64
        || !hex.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return None;
    }
    Some((repo.to_string(), digest.to_string()))
}

/// Whether a name of an image (`repository:tag` or `repository@digest`, as `GET /images/json` lists them) is in one of
/// the project's repositories. Docker lists Docker Hub's images without `docker.io/`.
fn project_name(name: &str) -> bool {
    let repo = match name.split_once('@') {
        Some((repo, _)) => repo,
        None => name.rsplit_once(':').map_or(name, |(repo, _)| repo),
    };
    repositories().iter().any(|r| r == repo || r.strip_prefix("docker.io/") == Some(repo))
}

/// An image's names, as `GET /images/json` lists them: its tags, then its digests.
fn image_names(i: &Value) -> Vec<&str> {
    ["RepoTags", "RepoDigests"]
        .iter()
        .flat_map(|k| i[*k].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .filter(|n| !n.starts_with("<none>"))
        .collect()
}

/// An image of the project's other than `keep`: it has names, and every one is in the project's repositories.
fn earlier_image(i: &Value, keep: &str) -> bool {
    let names = image_names(i);
    i["Id"].as_str().is_some_and(|id| id != keep) && !names.is_empty() && names.iter().all(|n| project_name(n))
}

/// After an upgrade: removes the project's images other than `keep`, the one the container runs now. That is the
/// version the upgrade replaced and any that earlier packages (which never removed one), failed upgrades or removed
/// installs left behind; one a container uses (a stopped one too) stays. Docker removes an image by its id only when
/// it has one tag at most, so each loses its names in turn, tags first, and the last one takes the image along.
/// Returns the versions removed.
pub fn remove_earlier_images(d: &Docker, keep: &str) -> Vec<String> {
    if keep.is_empty() {
        return Vec::new();
    }
    let (Ok(images), Ok(used)) = (d.images(), d.used_images()) else { return Vec::new() };
    images
        .iter()
        .filter(|i| earlier_image(i, keep) && !i["Id"].as_str().is_some_and(|id| used.contains(id)))
        .filter_map(|i| {
            let id = i["Id"].as_str()?;
            for name in image_names(i) {
                d.remove_image(name).ok()?;
            }
            if d.inspect_image(id).ok()?.is_some() {
                return None;
            }
            let version = i["Labels"]["org.opencontainers.image.version"].as_str().filter(|v| !v.is_empty());
            Some(version.map_or_else(|| id.trim_start_matches("sha256:").chars().take(12).collect(), str::to_string))
        })
        .collect()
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
        "hostname": i["Config"]["Hostname"].as_str().unwrap_or(""),
    })
}

/// The settings of the container that went away last, and why (`removed`, `failed`).
pub fn previous(store: &Store) -> (Option<Config>, Option<String>) {
    match store.read::<Value>("previous") {
        Some(v) => (serde_json::from_value(v["config"].clone()).ok(), v["kind"].as_str().map(str::to_string)),
        None => (None, None),
    }
}

/// Keeps the settings of the container that went away, and the version that last ran on its data folder: `ran`, else
/// the one kept before for the same folder.
pub fn set_previous(store: &Store, config: &Config, kind: &str, ran: Option<&str>) {
    let version = ran.filter(|v| !v.is_empty()).map(str::to_string).or_else(|| {
        let old: Value = store.read("previous")?;
        let same = old["config"]["folders"]["data"].as_str() == Some(config.folders.data.as_str());
        old["version"].as_str().filter(|_| same).map(str::to_string)
    });
    let _ = store.write("previous", &json!({ "config": config, "kind": kind, "version": version }));
}

/// The newest version known to have run on the data folder `folder` when it holds a database: the one kept with the
/// previous container's settings for this folder, and the copies upgrades leave (`icloud-vault-<from>.db`, the
/// version before an upgrade, so only a lower bound).
pub fn data_version(store: &Store, folder: &str) -> Option<Version> {
    let at = sys::host(folder);
    if !at.join(dbfile::DB).exists() {
        return None;
    }
    let kept = store
        .read::<Value>("previous")
        .filter(|p| p["config"]["folders"]["data"].as_str() == Some(folder))
        .and_then(|p| Version::parse(p["version"].as_str()?));
    let copies = crate::rules::data_version(&at).and_then(|v| Version::parse(&v));
    kept.into_iter().chain(copies).max()
}

/// Why an install of `pick` can't use the data folder `folder`: its data comes from a newer version, whose database
/// an older one refuses.
pub fn data_refusal(store: &Store, folder: &str, pick: &InstallImage) -> Option<Msg> {
    let data = data_version(store, folder)?;
    if Version::parse(&pick.version)? >= data {
        return None;
    }
    let data = data.to_string();
    Some(match pick.fallback {
        None | Some(Fallback::NoneFits) => msg!(
            "This folder holds data of Vault for iCloud {version}, newer than {installs}, the newest version this package can install. Install a newer package first, or choose another folder.",
            version = &data,
            installs = &pick.version
        ),
        Some(_) => msg!(
            "This folder holds data of Vault for iCloud {version}, newer than {installs}, the version built into this package, and GitHub can't be asked for a newer one right now. Try again later, or choose another folder.",
            version = &data,
            installs = &pick.version
        ),
    })
}

/// A container left aside by an upgrade whose worker died (`icloud-vault-previous` while `icloud-vault` is gone) is
/// put back under its name, as the rollback would have done. Only while no job runs.
pub fn recover(store: &Store, d: &Docker) {
    let Ok(Some(_lock)) = jobs::try_lock(store, Duration::ZERO) else { return };
    let (Ok(None), Ok(Some(prev))) = (managed(d, config::name()), managed(d, config::previous_name())) else { return };
    let id = prev["Id"].as_str().unwrap_or("").to_string();
    if d.rename(&id, config::name()).is_ok() {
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
    if let Some(i) = managed(d, config::name())? {
        let config = config::config_of(&i).map(|c| with_domain(store, c));
        let code = config.as_ref().and_then(|c| dbfile::setup_code(&sys::host(&c.folders.data)));
        let address = config.as_ref().map(|c| address_view(store, &i, c));
        return Ok(json!({
            "installed": true,
            "container": container_view(&i),
            "config": config,
            "address": address,
            "https": null,
            "setupCode": code,
            "job": job,
        }));
    }
    let (prev, kind) = previous(store);
    let live = Live::new(d);
    Ok(json!({
        "installed": false,
        "container": null,
        "config": null,
        "address": null,
        "https": null,
        "setupCode": null,
        "job": job,
        "defaults": config::defaults(&live, remembered_mac(store, &live)),
        "previous": prev,
        "previousKind": if prev.is_some() { kind } else { None },
        "image": crate::updates::install_image(store).view(),
    }))
}

/// The domain name the page opens the website with: the one saved last (`state/domain.json`, empty for none), else
/// the one the container was made with (its label: a package installed again without its data folder).
pub fn domain(store: &Store, made_with: Option<&Config>) -> String {
    match store.read::<Value>("domain") {
        Some(v) => net::normalize_domain(v["domain"].as_str().unwrap_or("")),
        None => made_with.map(|c| c.network.domain.clone()).unwrap_or_default(),
    }
}

/// Saves the domain name (empty: none); it takes effect at once, and the next container made takes it as its host
/// name.
pub fn save_domain(store: &Store, domain: &str) -> std::io::Result<()> {
    store.write("domain", &json!({ "domain": domain }))
}

/// A container's config with the domain name in effect.
pub fn with_domain(store: &Store, mut c: Config) -> Config {
    c.network.domain = domain(store, Some(&c));
    c
}

/// The MAC address an own address gets: made the first time it is asked for, then kept (`state/mac.json`), so the
/// install shows the one the container will have.
pub fn remembered_mac(store: &Store, world: &dyn World) -> String {
    if let Some(m) = store.read::<Value>("mac").and_then(|v| v["mac"].as_str().and_then(net::normalize_mac)) {
        return m;
    }
    let mac = config::mac_for(world, "", None);
    let _ = store.write("mac", &json!({ "mac": mac }));
    mac
}

/// The address the container has on its own network now (the one Docker gave it, or the fixed one it is set to).
pub fn own_address(i: &Value) -> Option<String> {
    let network = i["HostConfig"]["NetworkMode"].as_str().unwrap_or("");
    let eps = docker::endpoints(&i["NetworkSettings"]["Networks"]);
    let ep = eps.iter().find(|e| e.network == network).or(eps.first())?;
    [&ep.address, &ep.configured].into_iter().find(|a| !a.is_empty()).cloned()
}

/// Where the website is (docs/api.md, `GET /service`): with an own address, the address the container has, since
/// when (DHCP), and whether the router has changed it since it was last seen, until the page says it has been seen.
fn address_view(store: &Store, i: &Value, c: &Config) -> Value {
    let n = &c.network;
    if !n.own() {
        return json!({ "ip": null, "since": null, "moved": null, "network": null });
    }
    let network = net::interfaces().into_iter().find(|f| f.iface == n.iface);
    let running = i["State"]["Running"].as_bool() == Some(true);
    let ip = if n.dhcp() { own_address(i).filter(|_| running) } else { Some(n.ip.clone()) };
    let mut seen: Value = store.read("address").unwrap_or(json!({}));
    if n.dhcp()
        && let Some(now) = &ip
    {
        let last = seen["ip"].as_str().unwrap_or("").to_string();
        if last != *now {
            if !last.is_empty() {
                seen["moved"] = json!({ "from": last, "at": util::now_rfc3339() });
            }
            seen["ip"] = json!(now);
            seen["since"] = json!(util::now_rfc3339());
            let _ = store.write("address", &seen);
        }
    }
    json!({
        "ip": ip,
        "since": if n.dhcp() { seen["since"].clone() } else { Value::Null },
        "moved": if n.dhcp() { seen["moved"].clone() } else { Value::Null },
        "network": network,
    })
}

/// `POST /service/address/seen`: the page has shown that the router changed the address.
pub fn address_seen(store: &Store) -> Value {
    let mut seen: Value = store.read("address").unwrap_or(json!({}));
    if seen.get("moved").is_some_and(|m| !m.is_null()) {
        seen["moved"] = Value::Null;
        let _ = store.write("address", &seen);
    }
    json!({})
}

/// Forgets the address last seen (the settings changed it on purpose).
pub fn forget_address(store: &Store) {
    store.remove("address");
}

/// `GET /service/stats`.
pub fn stats(d: &Docker) -> Result<Value, ApiError> {
    let none = json!({ "cpuPercent": null, "memoryBytes": null, "memoryLimitBytes": null });
    let Some(i) = managed(d, config::name())? else { return Ok(none) };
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
    let Some(i) = managed(d, config::name())? else { return Err(ApiError::new(409, "conflict", msg!("There is no container yet"))) };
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
    let Some(i) = managed(d, config::name())? else { return Err(ApiError::new(409, "conflict", msg!("There is no container yet"))) };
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
// The NAS around the container

/// Who uses `port` on the NAS, or `None` when it is free. This package's containers count as free.
pub fn port_user(containers: &[Listed], port: u16) -> Option<(&'static str, Option<String>, Msg)> {
    let qts = || Some(("qts", Some("QTS".to_string()), msg!("QTS's own pages use this port. Choose another one.")));
    for c in containers {
        if c.ports.contains(&port) && c.label(LABEL_MANAGED) != Some("1") {
            let m = msg!("The container {name} uses this port. Choose another one.", name = &c.name);
            return Some(("container", Some(c.name.clone()), m));
        }
    }
    match sys::listener(port) {
        Some(name) if name.as_deref().is_some_and(sys::is_qts_program) => qts(),
        Some(_) if sys::qts_ports().contains(&port) => qts(),
        Some(name) => Some(("process", name, msg!("Another program on the NAS uses this port. Choose another one."))),
        None if sys::qts_ports().contains(&port) => qts(),
        None => None,
    }
}

/// `POST /check/port`: the NAS's side of a mapping.
pub fn check_port(d: &Docker, port: i64) -> Value {
    if !(1..=i64::from(config::MAX_PORT)).contains(&port) {
        return json!({ "valid": false, "available": false, "usedBy": null,
            "msg": msg!("Enter a port from {min} to {max}", min = config::MIN_PORT, max = config::MAX_PORT) });
    }
    if port < i64::from(config::MIN_PORT) {
        return json!({ "valid": false, "available": false, "usedBy": null,
            "msg": msg!("The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.") });
    }
    match port_user(Live::new(d).containers(), port as u16) {
        Some((kind, name, m)) => json!({ "valid": true, "available": false, "usedBy": { "kind": kind, "name": name }, "msg": m }),
        None => json!({ "valid": true, "available": true, "usedBy": null, "msg": msg!("This port is free") }),
    }
}

/// `GET /network/mapping?httpPort=&httpsPort=`: the NAS's side a mapping of these ports would start from.
pub fn mapping(d: &Docker, http: u16, https: u16) -> Value {
    let (h, s) = config::nas_ports_for(&Live::new(d), http, https);
    json!({ "nasHttpPort": h, "nasHttpsPort": s })
}

/// Where the service reaches this manager from inside a container on `n` (`state/settings.json`'s `managerUrl`
/// overrides it).
pub fn manager_url(store: &Store, d: &Docker, n: &config::Network) -> String {
    let over = store.read::<Value>("settings").and_then(|s| s["managerUrl"].as_str().map(str::to_string));
    let gateway = d
        .network("bridge")
        .ok()
        .flatten()
        .and_then(|n| n["IPAM"]["Config"].as_array()?.iter().find_map(|c| c["Gateway"].as_str().map(str::to_string)));
    let nas = if n.own() { net::interfaces().into_iter().find(|i| i.iface == n.iface).and_then(|i| i.nas_address) } else { None };
    net::manager_url(over.as_deref(), n.own(), nas.as_deref(), gateway.as_deref(), sys::qts_http_port())
}

/// The MAC addresses of this package's containers and of the address a new install would have.
pub fn own_macs(store: &Store, d: &Docker) -> Vec<String> {
    let mut out = Vec::new();
    for c in all_managed(d).unwrap_or_default() {
        out.extend(c.endpoints.iter().map(|e| e.mac.clone()));
        if let Ok(Some(i)) = d.inspect(&c.id)
            && let Some(cfg) = config::config_of(&i)
        {
            out.push(cfg.network.mac);
        }
    }
    if let Some(m) = store.read::<Value>("mac").and_then(|v| v["mac"].as_str().map(str::to_string)) {
        out.push(m);
    }
    out.retain(|m| !m.is_empty());
    out
}

/// `POST /check/ip`: a fixed address on a network, as the page types it.
pub fn check_ip(store: &Store, d: &Docker, iface: &str, ip: &str) -> Value {
    let live = Live::new(d);
    let answer = |valid: bool, available: bool, reason: Option<&str>, m: Msg, mac: Option<String>, name: Option<String>| json!({ "valid": valid, "available": available, "reason": reason, "msg": m, "mac": mac, "name": name });
    let ifaces = live.interfaces();
    let Some(on) = ifaces.iter().find(|i| i.iface == iface) else {
        return answer(false, false, None, msg!("Choose a network"), None, None);
    };
    if let Some(m) = net::address_problem(ip, on) {
        return answer(false, false, None, m, None, None);
    }
    let ip = ip.trim().parse::<std::net::Ipv4Addr>().map(|a| a.to_string()).unwrap_or_default();
    if let Some(name) = net::address_user(&ip, &live.addresses(), &[]) {
        return answer(true, false, Some("container"), net::used_by_container(name), None, Some(name.to_string()));
    }
    match live.probe(on, &ip) {
        Probe::Answered(mac) if !own_macs(store, d).contains(&mac) => {
            let by = live.containers().iter().find(|c| c.endpoints.iter().any(|e| e.mac == mac)).map(|c| c.name.clone());
            answer(true, false, Some("lan"), net::used_on_the_network(&mac), Some(mac), by)
        }
        Probe::Unknown => answer(
            true,
            true,
            Some("unchecked"),
            msg!("Can't check right now whether another device uses this address. You can go on; the install checks again."),
            None,
            None,
        ),
        _ => answer(true, true, None, msg!("No device is using this address right now"), None, None),
    }
}

/// `POST /check/domain`: where `domain` points as the NAS looks it up, against the website's addresses. `mode` and `ip`
/// are the network to compare with (the install's); without them, the container's. With the NAS's address every
/// address of the NAS counts, `host` (the one the page was opened with) first when it is one of them.
pub fn check_domain(d: &Docker, b: &Value) -> Result<Value, ApiError> {
    let domain = net::normalize_domain(b["domain"].as_str().unwrap_or(""));
    let problem = if domain.is_empty() {
        Some(msg!("Enter the whole name, with at least one dot, for example photos.example.com."))
    } else {
        net::domain_problem(&domain)
    };
    if let Some(m) = problem {
        return Ok(net::domain_refused(m));
    }
    let installed = managed(d, config::name())?;
    let current = installed.as_ref().and_then(config::config_of);
    let mode = match b["mode"].as_str() {
        Some("nas") => Mode::Nas,
        Some("own") => Mode::Own,
        Some(_) => return Err(ApiError::bad_request()),
        None => current.as_ref().map(|c| c.network.mode).unwrap_or(Mode::Nas),
    };
    let ip = match b["mode"].as_str() {
        Some(_) => b["ip"].as_str().unwrap_or("").trim().to_string(),
        None => current.as_ref().map(|c| c.network.ip.trim().to_string()).unwrap_or_default(),
    };
    let expected: Vec<Ipv4Addr> = match mode {
        Mode::Nas => nas_addresses(b["host"].as_str().unwrap_or("")),
        Mode::Own if !ip.is_empty() => {
            vec![ip.parse().map_err(|_| ApiError::field("ip", msg!("An address looks like 192.168.1.50: four numbers from 0 to 255.")))?]
        }
        // An address from the router: the one the container has now, if it has one.
        Mode::Own => installed
            .as_ref()
            .filter(|i| current.as_ref().is_some_and(|c| c.network.dhcp()) && i["State"]["Running"].as_bool() == Some(true))
            .and_then(own_address)
            .and_then(|a| a.parse().ok())
            .into_iter()
            .collect(),
    };
    Ok(net::domain_answer(&expected, &net::resolve(&domain, net::LOOKUP_LIMIT)))
}

/// The NAS's own addresses: on its networks (the default one first), then any other it has; `host` first when it is
/// one of them.
fn nas_addresses(host: &str) -> Vec<Ipv4Addr> {
    let ifaces = net::interfaces();
    let mut out: Vec<Ipv4Addr> = Vec::new();
    let on_networks = ifaces.iter().filter(|i| i.default).chain(ifaces.iter().filter(|i| !i.default));
    for a in on_networks.filter_map(|i| i.nas_address.as_deref()?.parse().ok()).chain(net::local_addresses()) {
        if !out.contains(&a) {
            out.push(a);
        }
    }
    if let Some(at) = host.parse::<Ipv4Addr>().ok().and_then(|h| out.iter().position(|a| *a == h)) {
        let h = out.remove(at);
        out.insert(0, h);
    }
    out
}

/// The NAS as Docker and QTS see it now, asked at most once per request.
pub struct Live<'a> {
    d: &'a Docker,
    containers: OnceCell<Vec<Listed>>,
    interfaces: OnceCell<Vec<Interface>>,
}

impl<'a> Live<'a> {
    pub fn new(d: &'a Docker) -> Self {
        Live { d, containers: OnceCell::new(), interfaces: OnceCell::new() }
    }

    /// Every container on both daemons. A stopped container's ports are the ones it would publish when it starts.
    pub fn containers(&self) -> &[Listed] {
        self.containers.get_or_init(|| {
            let mut all = Vec::new();
            let daemons = std::iter::once(self.d.clone()).chain(Docker::container_station());
            for daemon in daemons {
                for mut c in daemon.list().unwrap_or_default() {
                    if c.state != "running"
                        && c.ports.is_empty()
                        && let Ok(Some(i)) = daemon.inspect(&c.id)
                    {
                        c.ports = docker::bound_ports(&i["HostConfig"]["PortBindings"]);
                    }
                    all.push(c);
                }
            }
            all
        })
    }

    /// The containers that are not this package's.
    fn others(&self) -> impl Iterator<Item = &Listed> {
        self.containers().iter().filter(|c| c.label(LABEL_MANAGED) != Some("1"))
    }
}

impl World for Live<'_> {
    fn port_user(&self, port: u16) -> Option<(&'static str, Option<String>, Msg)> {
        port_user(self.containers(), port)
    }

    fn interfaces(&self) -> Vec<Interface> {
        self.interfaces.get_or_init(net::interfaces).clone()
    }

    fn addresses(&self) -> Vec<(String, Vec<String>)> {
        self.others()
            .map(|c| {
                let ips = c.endpoints.iter().flat_map(|e| [e.configured.clone(), e.address.clone()]).filter(|a| !a.is_empty()).collect();
                (c.name.clone(), ips)
            })
            .collect()
    }

    fn macs(&self) -> Vec<String> {
        self.others().flat_map(|c| c.endpoints.iter().map(|e| e.mac.clone())).filter(|m| !m.is_empty()).collect()
    }

    fn probe(&self, on: &Interface, ip: &str) -> Probe {
        net::probe(on, ip)
    }

    fn users(&self) -> Vec<NasUser> {
        sys::users()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tests_registry_replaces_the_projects_repositories() {
        let project = ["ghcr.io/ctsite/icloud-vault", "docker.io/ctsite/icloud-vault"];
        assert_eq!(repositories_for(None), project);
        assert_eq!(repositories_for(Some("127.0.0.1:5000/acme/vault".into())), ["127.0.0.1:5000/acme/vault"]);
        assert_eq!(repositories_for(Some("localhost:5001/vault".into())), ["localhost:5001/vault"]);
        // Anything that is not a registry on loopback leaves the project's repositories as they are.
        for r in [
            "ghcr.io/someone/vault",
            "10.0.0.2:5000/vault",
            "127.0.0.1/vault",
            "127.0.0.1:0/vault",
            "127.0.0.1:70000/vault",
            "127.0.0.1:5000/",
            "127.0.0.1:5000//vault",
            "127.0.0.1:5000/Vault",
            "127.0.0.1:5000/vault:1.0.0",
            "127.0.0.1:5000/vault@sha256:00",
            "",
        ] {
            assert_eq!(repositories_for(Some(r.into())), project, "{r}");
        }
    }

    #[test]
    fn without_the_switch_the_projects_repositories_are_in_use() {
        assert_eq!(repositories(), ALLOWED_REPOSITORIES);
        assert_eq!(repository(), REPOSITORY);
        let d = format!("sha256:{}", "a".repeat(64));
        assert!(allowed_image(&format!("ghcr.io/ctsite/icloud-vault@{d}")).is_some());
        assert!(allowed_image(&format!("127.0.0.1:5000/acme/vault@{d}")).is_none());
        assert!(project_name("ctsite/icloud-vault:0.1.1") && !project_name("127.0.0.1:5000/acme/vault:0.1.1"));
    }

    /// Run with `cargo test --release`: a release build keeps the project's repositories and the container's name
    /// whatever the switches say.
    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_ignores_the_tests_switches() {
        // SAFETY: only Rust code in this process reads the environment, through std's lock.
        unsafe {
            std::env::set_var("ICVQ_IMAGE_REPOSITORY", "127.0.0.1:5000/acme/vault");
            std::env::set_var("ICVQ_CONTAINER_NAME", "vault-under-test");
            std::env::set_var("ICVQ_PUBLISH_ADDRESS", "127.0.0.1");
        }
        assert_eq!(repositories(), ALLOWED_REPOSITORIES);
        assert_eq!(config::name(), "icloud-vault");
        assert_eq!(config::previous_name(), "icloud-vault-previous");
        assert_eq!(config::publish_address(), None);
    }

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

    #[test]
    fn earlier_images_are_the_projects_only() {
        let d = "sha256:".to_string() + &"a".repeat(64);
        let image = |tags: Value, digests: Value| json!({ "Id": "sha256:old", "RepoTags": tags, "RepoDigests": digests });
        let earlier = |i: Value| earlier_image(&i, "sha256:now");
        assert!(earlier(image(json!([]), json!([format!("ghcr.io/ctsite/icloud-vault@{d}")]))));
        assert!(earlier(image(json!(["<none>:<none>"]), json!([format!("ghcr.io/ctsite/icloud-vault@{d}")]))));
        assert!(earlier(image(json!(["ghcr.io/ctsite/icloud-vault:0.1.1"]), json!([format!("ghcr.io/ctsite/icloud-vault@{d}")]))));
        // Docker Hub's, as Docker lists them and in full.
        assert!(earlier(image(json!([]), json!([format!("ctsite/icloud-vault@{d}")]))));
        assert!(earlier(image(json!(["docker.io/ctsite/icloud-vault:0.2.0"]), json!([]))));
        // Another project's, or one also named elsewhere.
        assert!(!earlier(image(json!([]), json!([format!("ghcr.io/evil/icloud-vault@{d}")]))));
        assert!(!earlier(image(json!(["homebridge/homebridge:latest"]), json!([]))));
        assert!(!earlier(image(json!(["mine:test"]), json!([format!("ghcr.io/ctsite/icloud-vault@{d}")]))));
        assert!(!earlier(image(json!(["<none>:<none>"]), json!(["<none>@<none>"]))));
        assert!(!earlier(image(json!(null), json!(null))));
        // The one the container runs.
        assert!(!earlier_image(&image(json!([]), json!([format!("ghcr.io/ctsite/icloud-vault@{d}")])), "sha256:old"));
    }
}
