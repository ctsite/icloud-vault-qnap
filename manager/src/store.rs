//! The manager's data folder (`<Install_Path>/data`, or `ICVQ_DATA`): jobs, the update check's answer, the settings of
//! the container that went away last, the plan of "upgrade everything" and run-time files. It is not part of the
//! package, so it survives upgrades of the package; removing the package removes it (the container and its folders
//! stay, and a reinstalled package takes the container over again by its labels).

use crate::util::write_atomic;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::fs;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

pub struct Store {
    pub root: PathBuf,
}

fn mkdir_private(p: &Path) {
    if !p.exists() {
        let _ = fs::DirBuilder::new().recursive(true).mode(0o700).create(p);
    }
}

impl Store {
    /// `ICVQ_DATA`, else `data/` in the install folder (`<Install_Path>/bin/<program>` → `<Install_Path>/data`).
    pub fn open() -> Store {
        let root = std::env::var_os("ICVQ_DATA")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| crate::sys::install_root().map(|r| r.join("data")).unwrap_or_else(|| PathBuf::from("data")));
        Store::at(root)
    }

    pub fn at(root: PathBuf) -> Store {
        let s = Store { root };
        for d in [s.root.clone(), s.jobs_dir(), s.state_dir(), s.run_dir(), s.locks_dir(), s.sessions_dir()] {
            mkdir_private(&d);
        }
        s
    }

    pub fn jobs_dir(&self) -> PathBuf {
        self.root.join("jobs")
    }
    pub fn state_dir(&self) -> PathBuf {
        self.root.join("state")
    }
    pub fn run_dir(&self) -> PathBuf {
        self.root.join("run")
    }
    pub fn locks_dir(&self) -> PathBuf {
        self.root.join("run/locks")
    }
    pub fn sessions_dir(&self) -> PathBuf {
        self.root.join("run/sessions")
    }

    /// `state/<name>.json`, or `None` when it is missing or unreadable.
    pub fn read<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let bytes = crate::util::read_limited(&self.state_dir().join(format!("{name}.json")), 4 << 20)?;
        serde_json::from_slice(&bytes).ok()
    }

    pub fn write<T: Serialize>(&self, name: &str, value: &T) -> std::io::Result<()> {
        write_atomic(&self.state_dir().join(format!("{name}.json")), &serde_json::to_vec_pretty(value).unwrap_or_default(), 0o600)
    }

    pub fn remove(&self, name: &str) {
        let _ = fs::remove_file(self.state_dir().join(format!("{name}.json")));
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn temp_store(tag: &str) -> Store {
        let dir = std::env::temp_dir().join(format!(
            "icvq-test-{tag}-{}-{}",
            std::process::id(),
            crate::util::hex(&crate::util::random_bytes(4).unwrap())
        ));
        Store::at(dir)
    }

    #[test]
    fn state_files_round_trip() {
        let s = temp_store("state");
        assert_eq!(s.read::<serde_json::Value>("x"), None);
        s.write("x", &serde_json::json!({ "a": 1 })).unwrap();
        assert_eq!(s.read::<serde_json::Value>("x").unwrap()["a"], 1);
        s.remove("x");
        assert_eq!(s.read::<serde_json::Value>("x"), None);
        let _ = fs::remove_dir_all(&s.root);
    }
}
