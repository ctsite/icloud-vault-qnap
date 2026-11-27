//! What the administrator chooses (docs/api.md, "Config"), the folder rules, and the container made from it.

use crate::error::{ApiError, Fields};
use crate::msg::Msg;
use crate::sys::{self, host, unhost};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

pub const SHARE: &str = "/share";
pub const NAME: &str = "icloud-vault";
pub const PREVIOUS_NAME: &str = "icloud-vault-previous";
pub const LABEL_MANAGED: &str = "icloud-vault-qnap.managed";
pub const LABEL_CONFIG: &str = "icloud-vault-qnap.config";
pub const MAX_PHOTO_FOLDERS: usize = 8;
pub const MIN_PORT: u16 = 1024;
pub const MAX_PORT: u16 = 65535;
/// Seconds the service gets to stop (`docker stop -t`), as the container's own stop timeout.
pub const STOP_TIMEOUT: u32 = 60;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhotoFolder {
    pub host: String,
    pub container: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Folders {
    pub data: String,
    pub cache: String,
    pub photos: Vec<PhotoFolder>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserRef {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub folders: Folders,
    pub port: u16,
    pub user: UserRef,
}

impl Config {
    /// Every host folder with its field path.
    pub fn folder_fields(&self) -> Vec<(String, String)> {
        let mut out =
            vec![("folders.data".to_string(), self.folders.data.clone()), ("folders.cache".to_string(), self.folders.cache.clone())];
        for (i, p) in self.folders.photos.iter().enumerate() {
            out.push((format!("folders.photos.{i}.host"), p.host.clone()));
        }
        out
    }

    /// What differs between two configs, as `apply`'s result names it.
    pub fn changes(&self, to: &Config) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self.folders != to.folders {
            out.push("folders");
        }
        if self.port != to.port {
            out.push("port");
        }
        if self.user != to.user {
            out.push("user");
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Folder rules

/// Lexically normalised as the page does it: one slash between names, no `.`, `..` takes the name before it away, no
/// trailing slash.
pub fn normalize(input: &str) -> String {
    let t = input.trim();
    if !t.starts_with('/') {
        return t.to_string();
    }
    let mut parts: Vec<&str> = Vec::new();
    for p in t.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    format!("/{}", parts.join("/"))
}

fn is_within(inner: &str, outer: &str) -> bool {
    inner == outer || inner.starts_with(&format!("{outer}/"))
}

fn outside_share() -> Msg {
    msg!("Only folders under {path} can be used", path = SHARE)
}

fn system_folder() -> Msg {
    msg!("System folders can't be used")
}

/// A path that names a system folder: a name starting with `.` or `@`, or Container Station's data.
pub fn system_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/share/") else { return false };
    let names: Vec<&str> = rest.split('/').collect();
    names.iter().any(|n| n.starts_with('.') || n.starts_with('@'))
        || names.windows(2).any(|w| w[0] == "Container" && w[1] == "container-station-data")
}

/// The rules on the text of one folder (the page checks the same).
pub fn text_problem(input: &str) -> Option<Msg> {
    let path = normalize(input);
    if path.is_empty() {
        return Some(msg!("Choose a folder"));
    }
    if !path.starts_with('/') || !is_within(&path, SHARE) || path == SHARE || path.len() > 4096 {
        return Some(outside_share());
    }
    if path.contains(['\0', '\n', '\r']) {
        return Some(outside_share());
    }
    if system_path(&path) {
        return Some(system_folder());
    }
    None
}

/// Where `path` really is (links followed), as a host path, and whether it exists. A folder that does not exist yet
/// is placed under its nearest folder that does, which must be inside a shared folder (the install creates the rest).
/// `Err` with the message for the page.
pub fn resolve(path: &str) -> Result<(String, bool), Msg> {
    let missing = || msg!("This folder does not exist, and neither does the folder above it");
    match fs::canonicalize(host(path)) {
        Ok(real) => {
            if !real.is_dir() {
                return Err(msg!("Choose a folder"));
            }
            Ok((unhost(&real).ok_or_else(outside_share)?, true))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let mut rest: Vec<&str> = Vec::new();
            let mut at = path;
            loop {
                let Some((parent, name)) = at.rsplit_once('/') else { return Err(missing()) };
                rest.push(name);
                at = if parent.is_empty() { "/" } else { parent };
                match fs::canonicalize(host(at)) {
                    Ok(r) if r.is_dir() => {
                        let base = unhost(&r).ok_or_else(outside_share)?;
                        // Only inside an existing shared folder: never a new shared folder or volume.
                        if base.strip_prefix("/share/").is_none_or(|b| b.split('/').count() < 2) {
                            return Err(missing());
                        }
                        rest.reverse();
                        return Ok((format!("{base}/{}", rest.join("/")), false));
                    }
                    Ok(_) => return Err(missing()),
                    Err(e) if e.kind() == io::ErrorKind::NotFound && at != "/" => continue,
                    Err(_) => return Err(missing()),
                }
            }
        }
        Err(_) => Err(msg!("Choose a folder")),
    }
}

/// The rules on where a folder really is: under `/share`, in a shared folder (never a volume's root), not in a system
/// folder.
pub fn place_problem(real: &str) -> Option<Msg> {
    let Some(rest) = real.strip_prefix("/share/") else { return Some(outside_share()) };
    if system_path(real) {
        return Some(system_folder());
    }
    // `/share/Photos` is a link to `/share/CACHEDEV1_DATA/Photos`: what it leads to is a volume and a shared folder.
    if rest.split('/').filter(|n| !n.is_empty()).count() < 2 {
        return Some(system_folder());
    }
    None
}

/// Every folder rule of a config, by field (each folder alone, then the folders together), with the paths
/// normalised.
pub fn folder_problems(config: &mut Config, disk: bool) -> Fields {
    let mut problems = Fields::new();
    config.folders.data = normalize(&config.folders.data);
    config.folders.cache = normalize(&config.folders.cache);
    for p in config.folders.photos.iter_mut() {
        p.host = normalize(&p.host);
    }
    let fields = config.folder_fields();
    let mut real: BTreeMap<String, String> = BTreeMap::new();
    for (field, path) in &fields {
        if let Some(m) = text_problem(path) {
            problems.insert(field.clone(), m);
            continue;
        }
        if disk {
            match resolve(path) {
                Ok((r, _)) => match place_problem(&r) {
                    Some(m) => {
                        problems.insert(field.clone(), m);
                    }
                    None => {
                        real.insert(field.clone(), r);
                    }
                },
                Err(m) => {
                    problems.insert(field.clone(), m);
                }
            }
        } else {
            real.insert(field.clone(), path.clone());
        }
    }
    // Together: by the lexical paths and by where they really are.
    let valid: Vec<&(String, String)> = fields.iter().filter(|(f, _)| !problems.contains_key(f)).collect();
    for (i, (field, path)) in valid.iter().enumerate() {
        for (other_field, other_path) in valid.iter().take(i) {
            let pairs = [(path.clone(), other_path.clone()), (real[field].clone(), real[other_field].clone())];
            for (mine, other) in pairs {
                if mine == other {
                    problems.insert(field.clone(), msg!("The same folder is chosen twice"));
                } else if is_within(&mine, &other) || is_within(&other, &mine) {
                    problems.entry(field.clone()).or_insert_with(|| msg!("A chosen folder can't be inside another chosen folder"));
                    if is_within(&other, &mine) {
                        problems
                            .entry(other_field.clone())
                            .or_insert_with(|| msg!("A chosen folder can't be inside another chosen folder"));
                    }
                }
            }
        }
    }
    problems
}

/// The container paths of the photo folders: `/icloud`, `/icloud<n>` (2–99), each once.
fn photo_mount_ok(p: &str) -> bool {
    if p == "/icloud" {
        return true;
    }
    p.strip_prefix("/icloud")
        .and_then(|n| (!n.starts_with('0')).then(|| n.parse::<u32>().ok()).flatten())
        .is_some_and(|n| (2..=99).contains(&n))
}

/// Checks a whole config for a write (install or apply); returns it with the paths normalised and the user's ids as
/// QTS has them now.
pub fn validate(mut config: Config, port_free: impl Fn(u16) -> Option<Msg>) -> Result<Config, ApiError> {
    let mut problems = folder_problems(&mut config, true);
    let n = config.folders.photos.len();
    if n == 0 {
        problems.insert("folders.photos.0.host".into(), msg!("Choose a folder"));
    }
    if n > MAX_PHOTO_FOLDERS {
        return Err(ApiError::bad_request());
    }
    let mut seen = Vec::new();
    for (i, p) in config.folders.photos.iter().enumerate() {
        if !photo_mount_ok(&p.container) || seen.contains(&p.container) {
            return Err(ApiError::bad_request().with_details(json!({ "field": format!("folders.photos.{i}.container") })));
        }
        seen.push(p.container.clone());
    }
    if config.port < MIN_PORT {
        problems.insert("port".into(), msg!("Enter a port from {min} to {max}", min = MIN_PORT, max = MAX_PORT));
    } else if let Some(m) = port_free(config.port) {
        problems.insert("port".into(), m);
    }
    if config.user.name.trim().is_empty() {
        problems.insert("user".into(), msg!("Choose a NAS user"));
    } else {
        match sys::users().into_iter().find(|u| u.name == config.user.name) {
            Some(u) => {
                config.user.uid = u.uid;
                config.user.gid = u.gid;
            }
            None => {
                problems.insert("user".into(), msg!("This NAS user no longer exists"));
            }
        }
    }
    if problems.is_empty() { Ok(config) } else { Err(ApiError::validation(problems)) }
}

/// The notes of `POST /check/folders`: the rules, plus what is on the disk.
pub fn folder_notes(mut config: Config) -> Value {
    let problems = folder_problems(&mut config, true);
    let mut notes = serde_json::Map::new();
    for (field, m) in &problems {
        notes.insert(field.clone(), json!({ "level": "error", "msg": m }));
    }
    for (field, path) in config.folder_fields() {
        if problems.contains_key(&field) {
            continue;
        }
        let real = host(&path);
        let Ok(meta) = fs::metadata(&real) else { continue };
        if field == "folders.data" && real.join("icloud-vault.db").exists() {
            let m = match data_version(&real) {
                Some(v) => msg!(
                    "This folder already holds Vault for iCloud data (version {version}); the new container continues with it",
                    version = v
                ),
                None => msg!("This folder already holds Vault for iCloud data; the new container continues with it"),
            };
            notes.insert(field, json!({ "level": "info", "msg": m }));
            continue;
        }
        if !writable_by(&meta, config.user.uid, config.user.gid) {
            notes.insert(field, json!({ "level": "warning", "msg": msg!("The run-as user can't write to this folder yet; the install gives it to that user") }));
            continue;
        }
        if fs::read_dir(&real).is_ok_and(|mut d| d.next().is_some()) {
            notes.insert(field, json!({ "level": "info", "msg": msg!("This folder is not empty; Vault for iCloud adds its own files next to what is there") }));
        }
    }
    json!({ "fields": notes })
}

/// Whether a folder's owner and mode let `uid:gid` write in it (ACLs aside).
pub fn writable_by(meta: &fs::Metadata, uid: u32, gid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;
    let mode = meta.mode();
    uid == 0 || (meta.uid() == uid && mode & 0o200 != 0) || (meta.gid() == gid && mode & 0o020 != 0) || mode & 0o002 != 0
}

/// The service version that last used a data folder: from the copies the upgrades made (`icloud-vault-<v>.db`), the
/// newest. The data folder holds nothing else that names the version.
pub fn data_version(data: &Path) -> Option<String> {
    let mut best: Option<crate::semver::Version> = None;
    for e in fs::read_dir(data).ok()?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(v) = name.strip_prefix("icloud-vault-").and_then(|n| n.strip_suffix(".db")) else { continue };
        if let Some(v) = crate::semver::Version::parse(v)
            && best.as_ref().is_none_or(|b| v > *b)
        {
            best = Some(v);
        }
    }
    best.map(|v| v.to_string())
}

/// What the wizard starts from: folders in `/share/Container/icloud-vault` (or in the first shared folder when there
/// is no `Container`), port 8484 or the next free one, the first user that is not `admin`.
pub fn defaults(port_free: impl Fn(u16) -> Option<Msg>) -> Config {
    let base = if host("/share/Container").is_dir() {
        "/share/Container/icloud-vault".to_string()
    } else {
        let mut shares: Vec<String> = fs::read_dir(host(SHARE))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| text_problem(&format!("/share/{n}")).is_none() && !n.ends_with("_DATA") && n != "homes" && n != "external")
            .filter(|n| host(&format!("/share/{n}")).is_dir())
            .collect();
        shares.sort();
        let first = if shares.iter().any(|s| s == "Public") {
            "Public".to_string()
        } else {
            shares.first().cloned().unwrap_or_else(|| "Public".into())
        };
        format!("/share/{first}/icloud-vault")
    };
    let port = (8484..8584).find(|p| port_free(*p).is_none()).unwrap_or(8484);
    let users = sys::users();
    let user = users.iter().find(|u| u.uid != 0).or(users.first());
    Config {
        folders: Folders {
            data: format!("{base}/data"),
            cache: format!("{base}/cache"),
            photos: vec![PhotoFolder { host: format!("{base}/icloud"), container: "/icloud".into() }],
        },
        port,
        user: user.map(|u| UserRef { name: u.name.clone(), uid: u.uid, gid: u.gid }).unwrap_or(UserRef {
            name: "admin".into(),
            uid: 0,
            gid: 0,
        }),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The container

/// What a container is made of besides the config: the image, the secret shared with the service, where the
/// service reaches this manager, and limits carried over from the container it replaces.
pub struct Make<'a> {
    pub config: &'a Config,
    pub image: &'a str,
    pub token: &'a str,
    pub manager_url: &'a str,
    pub limits: Option<&'a Value>,
}

/// The body of `POST /containers/create`.
pub fn create_body(m: &Make) -> Value {
    let c = m.config;
    let mut mounts = vec![
        json!({ "Type": "bind", "Source": c.folders.data, "Target": "/data" }),
        json!({ "Type": "bind", "Source": c.folders.cache, "Target": "/cache" }),
    ];
    for p in &c.folders.photos {
        mounts.push(json!({ "Type": "bind", "Source": p.host, "Target": p.container }));
    }
    let roots: Vec<&str> = c.folders.photos.iter().map(|p| p.container.as_str()).collect();
    let port = format!("{}/tcp", c.port);
    let mut host_config = json!({
        "Mounts": mounts,
        "PortBindings": { port.clone(): [{ "HostPort": c.port.to_string() }] },
        "RestartPolicy": { "Name": "unless-stopped", "MaximumRetryCount": 0 },
        "Tmpfs": { "/tmp": "rw,nosuid,nodev,size=512m" },
        "LogConfig": { "Type": "json-file", "Config": { "max-size": "10m", "max-file": "3" } },
    });
    if let Some(old) = m.limits {
        for k in ["Memory", "MemorySwap", "MemoryReservation", "NanoCpus", "CpuShares", "CpuQuota", "CpuPeriod", "CpusetCpus", "PidsLimit"]
        {
            let v = &old[k];
            let set = match v {
                Value::Number(n) => n.as_i64().is_some_and(|n| n != 0),
                Value::String(s) => !s.is_empty(),
                _ => false,
            };
            if set {
                host_config[k] = v.clone();
            }
        }
    }
    json!({
        "Image": m.image,
        "Env": [
            format!("PUID={}", c.user.uid),
            format!("PGID={}", c.user.gid),
            format!("TZ={}", sys::timezone()),
            format!("ICV_BACKUP_ROOTS={}", roots.join(":")),
            format!("ICV_HTTP_PORT={}", c.port),
            format!("ICV_QPKG_MANAGER_URL={}", m.manager_url),
            format!("ICV_QPKG_TOKEN={}", m.token),
        ],
        "Labels": {
            LABEL_MANAGED: "1",
            LABEL_CONFIG: serde_json::to_string(c).unwrap_or_default(),
        },
        "ExposedPorts": { port: {} },
        "StopTimeout": STOP_TIMEOUT,
        "HostConfig": host_config,
    })
}

/// The config a managed container was made from (its label).
pub fn config_of(inspect: &Value) -> Option<Config> {
    let label = inspect["Config"]["Labels"][LABEL_CONFIG].as_str()?;
    serde_json::from_str(label).ok()
}

/// A value of the container's environment.
pub fn env_of(inspect: &Value, name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    inspect["Config"]["Env"].as_array()?.iter().filter_map(Value::as_str).find_map(|e| e.strip_prefix(&prefix)).map(str::to_string)
}

/// A new secret for the service: 32 random bytes in hex.
pub fn new_token() -> io::Result<String> {
    Ok(crate::util::hex(&crate::util::random_bytes(32)?))
}

/// Where the service reaches this manager from inside its container: the Docker bridge's gateway (the NAS as the
/// container sees it) and QTS's administration port. `settings.json`'s `managerUrl` overrides it.
pub fn manager_url(store: &crate::store::Store, docker: &crate::docker::Docker) -> String {
    if let Some(v) = store.read::<Value>("settings").and_then(|s| s["managerUrl"].as_str().map(str::to_string))
        && (v.starts_with("http://") || v.starts_with("https://"))
    {
        return v.trim_end_matches('/').to_string();
    }
    let gateway = docker
        .network("bridge")
        .ok()
        .flatten()
        .and_then(|n| n["IPAM"]["Config"].as_array()?.iter().find_map(|c| c["Gateway"].as_str().map(str::to_string)))
        .filter(|g| g.parse::<std::net::Ipv4Addr>().is_ok())
        .unwrap_or_else(|| "172.17.0.1".into());
    format!("http://{gateway}:{}/IcloudVault/api/service/v1", sys::qts_http_port())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> Config {
        Config {
            folders: Folders {
                data: "/share/Container/icloud-vault/data".into(),
                cache: "/share/Container/icloud-vault/cache".into(),
                photos: vec![
                    PhotoFolder { host: "/share/Photos/iCloud".into(), container: "/icloud".into() },
                    PhotoFolder { host: "/share/Archive/iCloud".into(), container: "/icloud2".into() },
                ],
            },
            port: 8484,
            user: UserRef { name: "photos".into(), uid: 1001, gid: 100 },
        }
    }

    #[test]
    fn normalises_like_the_page() {
        assert_eq!(normalize(" /share//Photos/./iCloud/ "), "/share/Photos/iCloud");
        assert_eq!(normalize("/share/Photos/../Archive"), "/share/Archive");
        assert_eq!(normalize("share/x"), "share/x");
    }

    #[test]
    fn text_rules() {
        assert_eq!(text_problem("").unwrap().key, "Choose a folder");
        assert_eq!(text_problem("/share").unwrap().key, "Only folders under {path} can be used");
        assert_eq!(text_problem("/etc/config").unwrap().key, "Only folders under {path} can be used");
        assert_eq!(text_problem("/share/Public/@Recycle").unwrap().key, "System folders can't be used");
        assert_eq!(text_problem("/share/CACHEDEV1_DATA/.qpkg/x").unwrap().key, "System folders can't be used");
        assert_eq!(text_problem("/share/Container/container-station-data/lib").unwrap().key, "System folders can't be used");
        assert!(text_problem("/share/Container/icloud-vault").is_none());
        assert_eq!(place_problem("/share/CACHEDEV1_DATA").unwrap().key, "System folders can't be used", "a volume's root");
        assert!(place_problem("/share/CACHEDEV1_DATA/Photos").is_none());
    }

    #[test]
    fn folders_together() {
        let mut c = cfg();
        assert!(folder_problems(&mut c, false).is_empty());
        let mut c = cfg();
        c.folders.cache = c.folders.data.clone();
        assert_eq!(folder_problems(&mut c, false)["folders.cache"].key, "The same folder is chosen twice");
        let mut c = cfg();
        c.folders.data = "/share/Photos/iCloud/data".into();
        let p = folder_problems(&mut c, false);
        assert_eq!(p["folders.photos.0.host"].key, "A chosen folder can't be inside another chosen folder");
        assert_eq!(p["folders.data"].key, "A chosen folder can't be inside another chosen folder");
    }

    #[test]
    fn photo_mounts() {
        assert!(photo_mount_ok("/icloud"));
        assert!(photo_mount_ok("/icloud2"));
        assert!(photo_mount_ok("/icloud99"));
        for bad in ["/icloud1", "/icloud100", "/icloud02", "/data", "/icloud/x", "/icloudx", "/photos", "/photos2"] {
            assert!(!photo_mount_ok(bad), "{bad}");
        }
    }

    #[test]
    fn the_container_carries_the_config() {
        let c = cfg();
        let body = create_body(&Make {
            config: &c,
            image: "ghcr.io/ctsite/icloud-vault@sha256:aa",
            token: "t0k",
            manager_url: "http://172.17.0.1:8080/IcloudVault/api/service/v1",
            limits: Some(&json!({ "Memory": 4_000_000_000u64, "NanoCpus": 0, "CpusetCpus": "" })),
        });
        let env: Vec<&str> = body["Env"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert!(env.contains(&"PUID=1001") && env.contains(&"PGID=100"));
        assert!(env.contains(&"ICV_BACKUP_ROOTS=/icloud:/icloud2"));
        assert!(!env.iter().any(|e| e.starts_with("ICV_PHOTO_ROOTS=")));
        assert!(env.contains(&"ICV_HTTP_PORT=8484"));
        assert!(env.contains(&"ICV_QPKG_TOKEN=t0k"));
        assert_eq!(body["HostConfig"]["PortBindings"]["8484/tcp"][0]["HostPort"], "8484");
        assert_eq!(body["HostConfig"]["RestartPolicy"]["Name"], "unless-stopped");
        assert_eq!(body["HostConfig"]["Memory"], 4_000_000_000u64);
        assert!(body["HostConfig"].get("NanoCpus").is_none());
        assert_eq!(body["HostConfig"]["Mounts"][3]["Target"], "/icloud2");
        assert_eq!(body["StopTimeout"], 60);
        let inspect = json!({ "Config": { "Labels": body["Labels"], "Env": body["Env"] } });
        assert_eq!(config_of(&inspect), Some(c));
        assert_eq!(env_of(&inspect, "ICV_QPKG_TOKEN").as_deref(), Some("t0k"));
    }

    #[test]
    fn changes_are_named() {
        let a = cfg();
        let mut b = cfg();
        b.port = 8500;
        assert_eq!(a.changes(&b), ["port"]);
        b.user.name = "anna".into();
        b.folders.cache = "/share/Container/c".into();
        assert_eq!(a.changes(&b), ["folders", "port", "user"]);
    }
}
