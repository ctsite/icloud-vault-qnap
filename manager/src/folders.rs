//! The folder browser of the wizard and the settings (`GET /fs`, `POST /fs/mkdir`), and preparing the folders of a
//! config before a container uses them.

use crate::config::{Config, SHARE};
use crate::error::ApiError;
use crate::msg::Msg;
use crate::rules as config;
use crate::sys::{self, host, unhost};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::os::unix::fs::DirBuilderExt;

const MAX_ENTRIES: usize = 2000;

/// Hidden and system entries the browser leaves out. At `/share` the volumes (`CACHEDEV1_DATA`) and NFS's folder are
/// left out too: the shared folders are links into them.
fn hidden(name: &str, at_share: bool) -> bool {
    name.starts_with('.')
        || name.starts_with('@')
        || name == "lost+found"
        || (at_share && (name.ends_with("_DATA") || name.starts_with("NFSv=")))
}

fn bad_path(m: Msg) -> ApiError {
    ApiError::field("path", m)
}

/// `GET /fs`: the folders in `path`.
pub fn list(path: &str) -> Result<Value, ApiError> {
    let norm = config::normalize(if path.trim().is_empty() { SHARE } else { path });
    let at_share = norm == SHARE;
    if !at_share && let Some(m) = config::text_problem(&norm) {
        return Err(bad_path(m));
    }
    let real = fs::canonicalize(host(&norm)).map_err(|_| ApiError::not_found())?;
    if !real.is_dir() {
        return Err(ApiError::not_found());
    }
    let real_s = unhost(&real).unwrap_or_default();
    if !at_share {
        if !real_s.starts_with("/share/") {
            return Err(bad_path(msg!("Only folders under {path} can be used", path = SHARE)));
        }
        if config::system_path(&real_s) {
            return Err(bad_path(msg!("System folders can't be used")));
        }
    }
    let mut dirs = Vec::new();
    for entry in fs::read_dir(&real).map_err(|_| ApiError::not_found())?.flatten().take(MAX_ENTRIES * 4) {
        let name = entry.file_name().to_string_lossy().to_string();
        if hidden(&name, at_share) || name.contains(['\n', '\r']) {
            continue;
        }
        let Ok(child_real) = fs::canonicalize(entry.path()) else { continue };
        if !child_real.is_dir() {
            continue;
        }
        let Some(child_real) = unhost(&child_real) else { continue };
        let child = format!("{norm}/{name}");
        if config::text_problem(&child).is_some() || !child_real.starts_with("/share/") || config::system_path(&child_real) {
            continue;
        }
        let selectable = config::place_problem(&child_real).is_none();
        dirs.push(json!({ "name": name, "path": child, "selectable": selectable }));
        if dirs.len() >= MAX_ENTRIES {
            break;
        }
    }
    dirs.sort_by_key(|d| d["name"].as_str().unwrap_or("").to_lowercase());
    let parent =
        if at_share { Value::Null } else { json!(norm.rsplit_once('/').map(|(p, _)| p).filter(|p| !p.is_empty()).unwrap_or(SHARE)) };
    let free = if at_share { Value::Null } else { json!(sys::free_bytes(&real)) };
    Ok(json!({ "path": norm, "parent": parent, "dirs": dirs, "freeBytes": free }))
}

/// `POST /fs/mkdir`: creates one folder whose parent exists and passes the rules, owned by `admin`.
pub fn mkdir(path: &str) -> Result<Value, ApiError> {
    let raw = path.trim();
    let norm = config::normalize(raw);
    let name = norm.rsplit_once('/').map(|(_, n)| n).unwrap_or("");
    let typed = raw.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    if name.is_empty() || name.len() > 255 || name.starts_with('.') || name.starts_with('@') || typed == "." || typed == ".." {
        return Err(bad_path(msg!("A folder name can't contain / or start with a dot")));
    }
    if let Some(m) = config::text_problem(&norm) {
        return Err(bad_path(m));
    }
    if fs::symlink_metadata(host(&norm)).is_ok() {
        return Err(bad_path(msg!("A folder with this name already exists")));
    }
    let parent = norm.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
    if !fs::metadata(host(parent)).is_ok_and(|m| m.is_dir()) {
        return Err(bad_path(msg!("This folder does not exist, and neither does the folder above it")));
    }
    let (real, exists) = config::resolve(&norm).map_err(bad_path)?;
    if exists {
        return Err(bad_path(msg!("A folder with this name already exists")));
    }
    if let Some(m) = config::place_problem(&real) {
        return Err(bad_path(m));
    }
    fs::DirBuilder::new().mode(0o755).create(host(&norm)).map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => bad_path(msg!("A folder with this name already exists")),
        _ => ApiError::internal(&e.to_string()),
    })?;
    Ok(json!({ "path": norm }))
}

/// Creates the folders of a config that do not exist yet (and the folders above them inside their shared folder),
/// owned by the run-as user. Existing folders are left as they are: the service gives `/data` and `/cache` to the
/// run-as user itself when it starts, and never changes the photo folders. Returns the folders created.
pub fn prepare(config: &Config) -> Result<Vec<String>, (String, io::Error)> {
    let mut created = Vec::new();
    for (_, path) in config.folder_fields() {
        // The missing folders from the top down.
        let mut todo = Vec::new();
        let mut at = path.as_str();
        while fs::symlink_metadata(host(at)).is_err() {
            todo.push(at.to_string());
            match at.rsplit_once('/') {
                Some((parent, _)) if parent.len() > SHARE.len() => at = parent,
                _ => break,
            }
        }
        if todo.is_empty() && !fs::metadata(host(&path)).is_ok_and(|m| m.is_dir()) {
            return Err((path.clone(), io::Error::new(io::ErrorKind::AlreadyExists, "not a folder")));
        }
        for dir in todo.into_iter().rev() {
            let p = host(&dir);
            match fs::DirBuilder::new().mode(0o755).create(&p) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err((dir.clone(), e)),
            }
            if let Err(e) = std::os::unix::fs::chown(&p, Some(config.user.uid), Some(config.user.gid)) {
                // Only root may give a folder away; the tests run as someone else.
                if !(cfg!(debug_assertions) && e.kind() == io::ErrorKind::PermissionDenied) {
                    return Err((dir.clone(), e));
                }
            }
            created.push(dir);
        }
    }
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_system_entries() {
        assert!(hidden(".qpkg", false));
        assert!(hidden("@Recycle", false));
        assert!(hidden("CACHEDEV1_DATA", true));
        assert!(!hidden("CACHEDEV1_DATA", false));
        assert!(hidden("NFSv=4", true));
        assert!(!hidden("Photos", true));
    }
}
