//! The folder rules (docs/api.md, "Folder rules"): which NAS folders a config may name, alone and together, and what
//! `POST /check/folders` says about them. The page checks the text the same way while the administrator types; the
//! manager checks again, with the disk, on every write.
//!
//! The manager can bind any folder of the NAS into the container, which is as much as root can do, so every folder
//! must be in a shared folder under `/share`. The one exception, for the HTTPS certificate folder and the other
//! folders only: a link in a shared folder that leads out of `/share` (an administrator's way of handing a system
//! folder such as QTS's certificate folder to containers), when the link belongs to root and leads to no control or
//! system place. Such a folder is mounted read-only.

use crate::config::{Config, SHARE};
use crate::error::Fields;
use crate::msg::Msg;
use crate::sys::{host, unhost};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::os::unix::fs::MetadataExt;

/// Where the certificate folder is inside the container.
pub const CERTS: &str = "/certs";
/// The file names of certificates and keys.
const CERT_EXTENSIONS: [&str; 4] = ["pem", "crt", "cer", "key"];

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

pub fn is_within(inner: &str, outer: &str) -> bool {
    inner == outer || inner.starts_with(&format!("{}/", outer.trim_end_matches('/')))
}

fn outside_share() -> Msg {
    msg!("Only folders under {path} can be used", path = SHARE)
}

fn system_folder() -> Msg {
    msg!("System folders can't be used")
}

fn missing_folder() -> Msg {
    msg!("This folder does not exist. Create it in File Station, or choose another one.")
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

/// Places outside `/share` a link may never lead to: control and system trees, and whole system folders (a folder
/// inside one, such as QTS's certificate folder under `/etc/config`, is not refused here).
fn refused_target(real: &str) -> bool {
    let names: Vec<&str> = real.split('/').filter(|n| !n.is_empty()).collect();
    if names.is_empty() || names.iter().any(|n| *n == ".qpkg" || n.starts_with(".@") || *n == "@Recycle") {
        return true;
    }
    const TREES: [&str; 8] = ["/proc", "/sys", "/dev", "/run", "/var/run", "/var/lock", "/tmp", "/root"];
    const WHOLE: [&str; 14] = [
        "/etc",
        "/etc/config",
        "/mnt",
        "/mnt/HDA_ROOT",
        "/mnt/HDA_ROOT/.config",
        "/mnt/ext",
        "/var",
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/home",
        "/opt",
        "/share",
    ];
    TREES.iter().any(|t| is_within(real, t)) || WHOLE.contains(&real)
}

/// The uid that counts as root for the owner of a link (the tests run as someone else).
fn root_uid() -> u32 {
    crate::util::test_env("ICVQ_TEST_ROOT_UID").and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// For a folder under `/share` that really is outside it (`real`): whether the step that leaves `/share` is a link
/// root put there and the place it leads to is allowed.
pub fn admin_link_outside(path: &str, real: &str) -> bool {
    if is_within(real, SHARE) || refused_target(real) {
        return false;
    }
    let mut at = String::new();
    for name in path.split('/').filter(|n| !n.is_empty()) {
        at.push('/');
        at.push_str(name);
        let Ok(r) = fs::canonicalize(host(&at)) else { return false };
        let r = unhost(&r).unwrap_or_default();
        if is_within(&r, SHARE) {
            continue;
        }
        return fs::symlink_metadata(host(&at)).is_ok_and(|m| m.file_type().is_symlink() && m.uid() == root_uid());
    }
    false
}

/// What a folder is, for the messages (`{kind}`; the page words it).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Data,
    Cache,
    Backup,
    Certificates,
    Other,
}

impl Kind {
    pub fn word(self) -> &'static str {
        match self {
            Kind::Data => "data",
            Kind::Cache => "cache",
            Kind::Backup => "backup",
            Kind::Certificates => "certificates",
            Kind::Other => "other",
        }
    }

    /// The folders the package makes and owns (the others are only read).
    fn owned(self) -> bool {
        matches!(self, Kind::Data | Kind::Cache | Kind::Backup)
    }
}

/// One folder of a config.
#[derive(Clone, Debug)]
pub struct Chosen {
    pub field: String,
    pub kind: Kind,
    pub path: String,
    /// Where it is inside the container.
    pub inside: String,
}

/// Every NAS folder of a config with its field, kind and place in the container.
pub fn chosen(c: &Config) -> Vec<Chosen> {
    let mut out = vec![
        Chosen { field: "folders.data".into(), kind: Kind::Data, path: c.folders.data.clone(), inside: "/data".into() },
        Chosen { field: "folders.cache".into(), kind: Kind::Cache, path: c.folders.cache.clone(), inside: "/cache".into() },
    ];
    for (i, p) in c.folders.photos.iter().enumerate() {
        out.push(Chosen {
            field: format!("folders.photos.{i}.host"),
            kind: Kind::Backup,
            path: p.host.clone(),
            inside: p.container.clone(),
        });
    }
    if !c.folders.certificates.trim().is_empty() {
        out.push(Chosen {
            field: "folders.certificates".into(),
            kind: Kind::Certificates,
            path: c.folders.certificates.clone(),
            inside: CERTS.into(),
        });
    }
    for (i, x) in c.folders.extra.iter().enumerate() {
        out.push(Chosen { field: format!("folders.extra.{i}.host"), kind: Kind::Other, path: x.host.clone(), inside: x.container.clone() });
    }
    out
}

/// Normalises the paths of a config as the page does.
pub fn normalize_config(c: &mut Config) {
    c.folders.data = normalize(&c.folders.data);
    c.folders.cache = normalize(&c.folders.cache);
    for p in c.folders.photos.iter_mut() {
        p.host = normalize(&p.host);
    }
    c.folders.certificates = if c.folders.certificates.trim().is_empty() { String::new() } else { normalize(&c.folders.certificates) };
    for x in c.folders.extra.iter_mut() {
        x.host = normalize(&x.host);
        x.container = normalize(&x.container);
    }
}

/// Where a folder really is, by the rules of its kind; `Err` with the message. `Ok(None)` for a folder that may be
/// missing (data, cache, backup: the install makes it) and is.
fn real_place(f: &Chosen) -> Result<Option<String>, Msg> {
    if f.kind.owned() {
        let (real, _) = resolve(&f.path)?;
        return match place_problem(&real) {
            Some(m) => Err(m),
            None => Ok(Some(real)),
        };
    }
    let real = match fs::canonicalize(host(&f.path)) {
        Ok(r) if r.is_dir() => unhost(&r).ok_or_else(outside_share)?,
        Ok(_) => return Err(msg!("Choose a folder")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(missing_folder()),
        Err(_) => return Err(missing_folder()),
    };
    if is_within(&real, SHARE) {
        return match place_problem(&real) {
            Some(m) => Err(m),
            None => Ok(Some(real)),
        };
    }
    if admin_link_outside(&f.path, &real) { Ok(Some(real)) } else { Err(outside_share()) }
}

/// Every folder rule of a config, by field: each folder alone, then the folders together. The paths are normalised
/// first. Without `disk`, only the text is looked at.
pub fn folder_problems(config: &mut Config, disk: bool) -> Fields {
    normalize_config(config);
    let mut problems = Fields::new();
    let all = chosen(config);
    let mut real: BTreeMap<String, String> = BTreeMap::new();
    for f in &all {
        if let Some(m) = text_problem(&f.path) {
            problems.insert(f.field.clone(), m);
            continue;
        }
        if !disk {
            real.insert(f.field.clone(), f.path.clone());
            continue;
        }
        match real_place(f) {
            Ok(r) => {
                real.insert(f.field.clone(), r.unwrap_or_else(|| f.path.clone()));
            }
            Err(m) => {
                problems.insert(f.field.clone(), m);
            }
        }
    }
    let valid: Vec<&Chosen> = all.iter().filter(|f| !problems.contains_key(&f.field)).collect();
    for (i, mine) in valid.iter().enumerate() {
        for other in valid.iter().take(i) {
            let pairs = [(mine.path.clone(), other.path.clone()), (real[&mine.field].clone(), real[&other.field].clone())];
            for (a, b) in pairs {
                if let Some((field, m)) = together(mine, other, &a, &b) {
                    problems.entry(field).or_insert(m);
                }
                // Among the data, cache and backup folders, the outer one is wrong too.
                if mine.kind.owned() && other.kind.owned() && a != b && is_within(&b, &a) {
                    problems.entry(other.field.clone()).or_insert_with(|| msg!("A chosen folder can't be inside another chosen folder"));
                }
            }
        }
    }
    problems
}

/// The rule for two folders (`a` is `mine`'s path, `b` is `other`'s; `other` comes first in the config): the field
/// that is wrong and why. A certificate folder inside the data, cache or backup folder is only a note.
fn together(mine: &Chosen, other: &Chosen, a: &str, b: &str) -> Option<(String, Msg)> {
    let same = a == b;
    let mine_in = !same && is_within(a, b);
    let other_in = !same && is_within(b, a);
    if !same && !mine_in && !other_in {
        return None;
    }
    let kind = |f: &Chosen| f.kind.word();
    match (other.kind.owned(), mine.kind) {
        // Among the data, cache and backup folders.
        (true, k) if Kind::owned(k) => {
            let m =
                if same { msg!("The same folder is chosen twice") } else { msg!("A chosen folder can't be inside another chosen folder") };
            Some((mine.field.clone(), m))
        }
        (true, Kind::Certificates) if same => Some((
            mine.field.clone(),
            msg!(
                "This is a {kind} folder; it can't also be the certificate folder. Put the certificate in another folder.",
                kind = kind(other)
            ),
        )),
        (true, Kind::Certificates) if mine_in => None,
        (true, Kind::Other) if same => Some((mine.field.clone(), msg!("The same folder is chosen twice"))),
        (true, Kind::Other) if mine_in => {
            let at = format!("{}{}", other.inside, &a[b.len()..]);
            Some((
                mine.field.clone(),
                msg!(
                    "This folder is inside the {kind} folder, so Vault for iCloud already sees it, at {path}. There is no need to add it.",
                    kind = kind(other),
                    path = &at
                ),
            ))
        }
        // The other folder is inside this certificate or other folder.
        (true, _) => Some((
            mine.field.clone(),
            msg!(
                "The {kind} folder {path} is inside this folder. Chosen folders can't contain each other; choose another one.",
                kind = kind(other),
                path = &other.path
            ),
        )),
        // The certificate folder and the other folders among themselves.
        (false, _) => {
            let m =
                if same { msg!("The same folder is chosen twice") } else { msg!("A chosen folder can't be inside another chosen folder") };
            Some((mine.field.clone(), m))
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Places inside the container

/// The places inside the container that belong to Vault for iCloud, and what it keeps there (`{what}`; the page words
/// it).
const SERVICE_PLACES: [(&str, &str); 3] = [("/data", "data"), ("/cache", "cache"), ("/tmp", "temporary")];
/// Places the container's system needs.
const SYSTEM_PLACES: [&str; 15] =
    ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/proc", "/sys", "/dev", "/run", "/var", "/app", "/root", "/boot", "/opt"];

/// `/icloud`, `/icloud2` … and what is below them.
fn backup_place(p: &str) -> bool {
    let first = p.trim_start_matches('/').split('/').next().unwrap_or("");
    first.strip_prefix("icloud").is_some_and(|n| n.is_empty() || n.bytes().all(|b| b.is_ascii_digit()))
}

/// A free place inside the container for a folder named like `host`: `/mnt/<name>`, numbered when it is taken.
pub fn suggest_place(host: &str, taken: &[String]) -> String {
    let name: String = host
        .rsplit('/')
        .find(|n| !n.is_empty())
        .unwrap_or("folder")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' })
        .collect();
    let name = if name.trim_matches(['-', '.']).is_empty() { "folder".to_string() } else { name };
    let base = format!("/mnt/{name}");
    let clash = |p: &str| taken.iter().any(|t| is_within(p, t) || is_within(t, p));
    if !clash(&base) {
        return base;
    }
    (2..).map(|n| format!("{base}-{n}")).find(|p| !clash(p)).unwrap_or(base)
}

/// What is wrong with `place` as the place of another folder inside the container; `taken` are the places of the
/// other folders above it.
pub fn place_inside_problem(place: &str, host: &str, taken: &[String]) -> Option<Msg> {
    let example = suggest_place(host, taken);
    let raw = place.trim();
    if !raw.starts_with('/') || raw.len() > 4096 || raw.contains(['\0', '\n', '\r']) {
        return Some(msg!("The place starts with /, for example /mnt/import."));
    }
    let p = normalize(raw);
    if p == "/" {
        return Some(msg!(
            "Places under {root} are needed to run Vault for iCloud. Choose another one, for example {example}.",
            root = "/",
            example = &example
        ));
    }
    if is_within(&p, CERTS) {
        return Some(msg!(
            "/certs is kept for the HTTPS certificate folder. Choose another one, for example {example}.",
            example = &example
        ));
    }
    for (at, what) in SERVICE_PLACES {
        if is_within(&p, at) || is_within(at, &p) {
            return Some(msg!(
                "{path} is where Vault for iCloud keeps its {what}. Choose another one, for example {example}.",
                path = at,
                what = what,
                example = &example
            ));
        }
    }
    if backup_place(&p) {
        let root = format!("/{}", p.trim_start_matches('/').split('/').next().unwrap_or("icloud"));
        return Some(msg!(
            "{path} is where Vault for iCloud keeps its {what}. Choose another one, for example {example}.",
            path = &root,
            what = "backups",
            example = &example
        ));
    }
    if let Some(root) = SYSTEM_PLACES.iter().find(|r| is_within(&p, r)) {
        return Some(msg!(
            "Places under {root} are needed to run Vault for iCloud. Choose another one, for example {example}.",
            root = *root,
            example = &example
        ));
    }
    if let Some(t) = taken.iter().find(|t| is_within(&p, t) || is_within(t, &p)) {
        return Some(msg!(
            "Another folder above already uses {path}. Choose another one, for example {example}.",
            path = t,
            example = &example
        ));
    }
    None
}

/// The rules on the places of the other folders inside the container, by field.
pub fn place_problems(config: &Config) -> Fields {
    let mut out = Fields::new();
    let mut taken: Vec<String> = Vec::new();
    for (i, x) in config.folders.extra.iter().enumerate() {
        match place_inside_problem(&x.container, &x.host, &taken) {
            Some(m) => {
                out.insert(format!("folders.extra.{i}.container"), m);
            }
            None => taken.push(normalize(&x.container)),
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// What the disk says (`POST /check/folders`)

/// Whether a folder's owner and mode let `uid:gid` write in it (ACLs aside).
pub fn writable_by(meta: &fs::Metadata, uid: u32, gid: u32) -> bool {
    let mode = meta.mode();
    uid == 0 || (meta.uid() == uid && mode & 0o200 != 0) || (meta.gid() == gid && mode & 0o020 != 0) || mode & 0o002 != 0
}

/// Whether `uid:gid` may read a file (`r`) or list a folder (`r` and `x`), by owner and mode (ACLs aside).
pub fn readable_by(meta: &fs::Metadata, uid: u32, gid: u32) -> bool {
    let need = if meta.is_dir() { 0o5 } else { 0o4 };
    let mode = meta.mode();
    let bits = if meta.uid() == uid {
        (mode >> 6) & 0o7
    } else if meta.gid() == gid {
        (mode >> 3) & 0o7
    } else {
        mode & 0o7
    };
    uid == 0 || bits & need == need
}

/// The certificate and key files of a folder, by name.
fn certificate_files(dir: &std::path::Path) -> Vec<(String, fs::Metadata)> {
    let mut out: Vec<(String, fs::Metadata)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
            if !CERT_EXTENSIONS.contains(&ext.as_str()) {
                return None;
            }
            let meta = fs::metadata(e.path()).ok().filter(|m| m.is_file())?;
            Some((name, meta))
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn note(level: &str, m: Msg) -> Value {
    json!({ "level": level, "msg": m })
}

/// The notes of `POST /check/folders`: the rules, plus what is on the disk. A note may say `readOnly: true` (the
/// folder can only be read-only).
pub fn folder_notes(mut config: Config) -> Value {
    let mut problems = folder_problems(&mut config, true);
    problems.extend(place_problems(&config));
    let mut notes = serde_json::Map::new();
    for (field, m) in &problems {
        notes.insert(field.clone(), note("error", m.clone()));
    }
    let (uid, gid, user) = (config.user.uid, config.user.gid, config.user.name.clone());
    let all = chosen(&config);
    for f in &all {
        if problems.contains_key(&f.field) {
            continue;
        }
        let at = host(&f.path);
        let Ok(meta) = fs::metadata(&at) else { continue };
        let real = fs::canonicalize(&at).ok().and_then(|r| unhost(&r)).unwrap_or_else(|| f.path.clone());
        let outside = !is_within(&real, SHARE);
        let v = match f.kind {
            Kind::Data | Kind::Cache | Kind::Backup => owned_note(f, &at, &meta, uid, gid),
            Kind::Certificates => certificate_note(f, &all, &at, &real, outside, uid, gid, &user),
            Kind::Other => {
                if outside {
                    let mut v = note(
                        "warning",
                        msg!("This is a link to the NAS system folder {target}. It can be added, read-only.", target = &real),
                    );
                    v["readOnly"] = json!(true);
                    Some(v)
                } else if !readable_by(&meta, uid, gid) {
                    Some(note(
                        "warning",
                        msg!("The run-as user {user} can't read this folder yet. Give it read access in File Station.", user = &user),
                    ))
                } else {
                    Some(note("info", msg!("The folder exists; the run-as user {user} can read it.", user = &user)))
                }
            }
        };
        if let Some(v) = v {
            notes.insert(f.field.clone(), v);
        }
    }
    json!({ "fields": notes })
}

fn owned_note(f: &Chosen, at: &std::path::Path, meta: &fs::Metadata, uid: u32, gid: u32) -> Option<Value> {
    if f.kind == Kind::Data && at.join("icloud-vault.db").exists() {
        let m = match data_version(at) {
            Some(v) => msg!(
                "This folder already holds Vault for iCloud data (version {version}); the new container continues with it",
                version = v
            ),
            None => msg!("This folder already holds Vault for iCloud data; the new container continues with it"),
        };
        return Some(note("info", m));
    }
    if !writable_by(meta, uid, gid) {
        return Some(note("warning", msg!("The run-as user can't write to this folder yet; the install gives it to that user")));
    }
    if fs::read_dir(at).is_ok_and(|mut d| d.next().is_some()) {
        return Some(note("info", msg!("This folder is not empty; Vault for iCloud adds its own files next to what is there")));
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn certificate_note(
    f: &Chosen,
    all: &[Chosen],
    at: &std::path::Path,
    real: &str,
    outside: bool,
    uid: u32,
    gid: u32,
    user: &str,
) -> Option<Value> {
    // Inside the data, cache or backup folder: Vault for iCloud reads it there already.
    if let Some(owner) = all.iter().find(|o| o.kind.owned() && is_within(&f.path, &o.path) && f.path != o.path) {
        let inside = format!("{}{}", owner.inside, &f.path[owner.path.len()..]);
        let m = if owner.kind == Kind::Data {
            msg!(
                "This folder is inside the data folder, so Vault for iCloud already reads it, as {path}. Leave this field empty.",
                path = &inside
            )
        } else {
            msg!(
                "This folder is inside the {kind} folder, so Vault for iCloud already sees it, at {path}. There is no need to add it.",
                kind = owner.kind.word(),
                path = &inside
            )
        };
        return Some(note("warning", m));
    }
    let files = certificate_files(at);
    let dir_ok = fs::metadata(at).is_ok_and(|m| readable_by(&m, uid, gid));
    if outside && uid != 0 {
        return Some(note(
            "warning",
            msg!(
                "This is a link to the NAS system folder {target}, whose files only admin can read, not the run-as user {user}. Copy the certificate to a shared folder {user} can read.",
                target = real,
                user = user
            ),
        ));
    }
    let Some((first, _)) = files.first() else {
        return Some(note(
            "warning",
            msg!(
                "This folder has no .pem, .crt, .cer or .key files. You can enter it and put the certificate in later, or enter the folder that holds it."
            ),
        ));
    };
    if let Some((name, _)) = files.iter().find(|(_, m)| !dir_ok || !readable_by(m, uid, gid)) {
        return Some(note(
            "warning",
            msg!(
                "The run-as user {user} can't read {fileName}, so HTTPS can't start with it. Give {user} read access in File Station, then press “Check again”.",
                user = user,
                fileName = name
            ),
        ));
    }
    Some(note(
        "info",
        msg!(
            "Found {count} certificate or key files, such as {fileName}; the run-as user {user} can read them.",
            count = files.len(),
            fileName = first,
            user = user
        ),
    ))
}

/// The service version that last used a data folder: from the copies the upgrades made (`icloud-vault-<v>.db`), the
/// newest. The data folder holds nothing else that names the version.
pub fn data_version(data: &std::path::Path) -> Option<String> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ExtraFolder;
    use crate::config::tests::cfg;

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
        assert_eq!(p["folders.data"].key, "A chosen folder can't be inside another chosen folder");
    }

    #[test]
    fn certificate_and_other_folders_with_the_rest() {
        let mut c = cfg();
        c.folders.certificates = "/share/Photos/iCloud".into();
        let p = folder_problems(&mut c, false);
        assert_eq!(
            p["folders.certificates"].key,
            "This is a {kind} folder; it can't also be the certificate folder. Put the certificate in another folder."
        );
        assert_eq!(p["folders.certificates"].args["kind"], "backup");

        let mut c = cfg();
        c.folders.certificates = "/share/Container/icloud-vault/data/tls".into();
        assert!(folder_problems(&mut c, false).is_empty(), "inside the data folder is only a note");

        let mut c = cfg();
        c.folders.certificates = "/share/Container".into();
        let p = folder_problems(&mut c, false);
        assert_eq!(
            p["folders.certificates"].key,
            "The {kind} folder {path} is inside this folder. Chosen folders can't contain each other; choose another one."
        );
        assert_eq!(p["folders.certificates"].args["path"], "/share/Container/icloud-vault/data");

        let mut c = cfg();
        c.folders.extra = vec![ExtraFolder { host: "/share/Photos/iCloud/2019".into(), container: "/mnt/2019".into(), read_only: true }];
        let p = folder_problems(&mut c, false);
        let m = &p["folders.extra.0.host"];
        assert_eq!(
            m.english(),
            "This folder is inside the backup folder, so Vault for iCloud already sees it, at /icloud/2019. There is no need to add it."
        );

        let mut c = cfg();
        c.folders.extra = vec![
            ExtraFolder { host: "/share/Public/scan-inbox".into(), container: "/mnt/a".into(), read_only: true },
            ExtraFolder { host: "/share/Public/scan-inbox/".into(), container: "/mnt/b".into(), read_only: true },
            ExtraFolder { host: "/share/Public".into(), container: "/mnt/c".into(), read_only: true },
        ];
        let p = folder_problems(&mut c, false);
        assert_eq!(p["folders.extra.1.host"].key, "The same folder is chosen twice");
        assert_eq!(p["folders.extra.2.host"].key, "A chosen folder can't be inside another chosen folder");
        assert!(!p.contains_key("folders.extra.0.host"));
    }

    #[test]
    fn places_inside_the_container() {
        let key = |p: &str| place_inside_problem(p, "/share/Public/scan-inbox", &[]).map(|m| m.key);
        assert_eq!(key("/mnt/scan-inbox"), None);
        assert_eq!(key("mnt/x").as_deref(), Some("The place starts with /, for example /mnt/import."));
        assert_eq!(
            key("/certs").as_deref(),
            Some("/certs is kept for the HTTPS certificate folder. Choose another one, for example {example}.")
        );
        let m = place_inside_problem("/data/x", "/share/Public/scan-inbox", &[]).unwrap();
        assert_eq!(m.english(), "/data is where Vault for iCloud keeps its data. Choose another one, for example /mnt/scan-inbox.");
        assert_eq!(place_inside_problem("/icloud3", "/share/a", &[]).unwrap().args["path"], "/icloud3");
        assert_eq!(place_inside_problem("/icloud3", "/share/a", &[]).unwrap().args["what"], "backups");
        assert_eq!(key("/icloudy"), None, "only /icloud and its numbered siblings");
        assert_eq!(place_inside_problem("/etc/x", "/share/a", &[]).unwrap().args["root"], "/etc");
        assert_eq!(place_inside_problem("/", "/share/a", &[]).unwrap().args["root"], "/");
        let taken = vec!["/mnt/scan-inbox".to_string()];
        let m = place_inside_problem("/mnt/scan-inbox/x", "/share/Public/scan-inbox", &taken).unwrap();
        assert_eq!(m.english(), "Another folder above already uses /mnt/scan-inbox. Choose another one, for example /mnt/scan-inbox-2.");
    }

    #[test]
    fn suggests_places() {
        assert_eq!(suggest_place("/share/Public/scan inbox", &[]), "/mnt/scan-inbox");
        assert_eq!(suggest_place("/share/Public/x", &["/mnt/x".into(), "/mnt/x-2".into()]), "/mnt/x-3");
    }

    #[test]
    fn read_permissions() {
        let dir = std::env::temp_dir().join(format!("icvq-perm-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let f = dir.join("key.pem");
        fs::write(&f, "x").unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&f, fs::Permissions::from_mode(0o600)).unwrap();
        let m = fs::metadata(&f).unwrap();
        assert!(readable_by(&m, m.uid(), m.gid()));
        assert!(!readable_by(&m, m.uid() + 1, m.gid() + 1));
        assert!(readable_by(&m, 0, 0), "root reads everything");
        fs::set_permissions(&f, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(readable_by(&fs::metadata(&f).unwrap(), m.uid() + 1, m.gid() + 1));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refused_link_targets() {
        assert!(!refused_target("/etc/config/stunnel"), "QTS's certificate folder");
        for p in ["/", "/etc", "/etc/config", "/proc/1", "/dev", "/tmp/x", "/root", "/share", "/var/run/docker"] {
            assert!(refused_target(p), "{p}");
        }
    }
}
