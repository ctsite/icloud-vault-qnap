//! The service's database as files in its data folder: the schema version (SQLite's `user_version`, which a version
//! raises when it changes the structure), the copy made before an upgrade and putting it back after a rollback.
//!
//! The data folder belongs to the container: whatever runs in it can put links there. This program runs as root, so
//! every file in that folder is opened without following links, created only when it does not exist yet, and given to
//! the folder's owner; nothing is ever opened through a path the container could have redirected.

use std::fs::{self, File, OpenOptions};
#[cfg(test)]
use std::io::Write;
use std::io::{self, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;

pub const DB: &str = "icloud-vault.db";

/// A file name the service may have chosen for its copy (`icloud-vault-<version>.db`).
pub fn valid_backup_name(name: &str) -> bool {
    let Some(v) = name.strip_prefix("icloud-vault-").and_then(|n| n.strip_suffix(".db")) else { return false };
    !v.is_empty() && v.len() <= 64 && !v.starts_with('.') && v.bytes().all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}

/// The version part of a file name: letters, digits, `.`, `_`, `+`, `-` only.
pub fn safe_version(v: &str) -> String {
    let s: String = v.chars().filter(|c| c.is_ascii_alphanumeric() || "._+-".contains(*c)).take(64).collect();
    let s = s.trim_start_matches('.').to_string();
    if s.is_empty() { "unknown".into() } else { s }
}

fn open_file(path: &Path) -> io::Result<File> {
    let f = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
    if !f.metadata()?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
    }
    Ok(f)
}

fn u32_be(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

/// The checksum SQLite's WAL uses: over 8-byte chunks, words in the byte order the magic names.
fn wal_checksum(data: &[u8], big: bool, mut s: (u32, u32)) -> (u32, u32) {
    for c in data.as_chunks::<8>().0 {
        let (x0, x1) = if big {
            (u32::from_be_bytes([c[0], c[1], c[2], c[3]]), u32::from_be_bytes([c[4], c[5], c[6], c[7]]))
        } else {
            (u32::from_le_bytes([c[0], c[1], c[2], c[3]]), u32::from_le_bytes([c[4], c[5], c[6], c[7]]))
        };
        s.0 = s.0.wrapping_add(x0).wrapping_add(s.1);
        s.1 = s.1.wrapping_add(x1).wrapping_add(s.0);
    }
    s
}

/// The newest committed copy of page 1 in a WAL file, as a reader would see it: frames are taken in order while
/// their salts and checksums hold, up to the last commit.
pub fn wal_page_one(wal: &[u8]) -> Option<Vec<u8>> {
    if wal.len() < 32 {
        return None;
    }
    let magic = u32_be(&wal[0..4]);
    let big = match magic {
        0x377f_0682 => false,
        0x377f_0683 => true,
        _ => return None,
    };
    let page = u32_be(&wal[8..12]) as usize;
    if !(512..=65536).contains(&page) || !page.is_power_of_two() {
        return None;
    }
    let (salt1, salt2) = (u32_be(&wal[16..20]), u32_be(&wal[20..24]));
    let mut sum = wal_checksum(&wal[0..24], big, (0, 0));
    if sum != (u32_be(&wal[24..28]), u32_be(&wal[28..32])) {
        return None;
    }
    let mut at = 32;
    let (mut pending, mut committed): (Option<Vec<u8>>, Option<Vec<u8>>) = (None, None);
    while at + 24 + page <= wal.len() {
        let h = &wal[at..at + 24];
        if (u32_be(&h[8..12]), u32_be(&h[12..16])) != (salt1, salt2) {
            break;
        }
        sum = wal_checksum(&h[0..8], big, sum);
        sum = wal_checksum(&wal[at + 24..at + 24 + page], big, sum);
        if sum != (u32_be(&h[16..20]), u32_be(&h[20..24])) {
            break;
        }
        if u32_be(&h[0..4]) == 1 {
            pending = Some(wal[at + 24..at + 24 + page].to_vec());
        }
        if u32_be(&h[4..8]) != 0 {
            // A commit: what came before it counts.
            if pending.is_some() {
                committed = pending.clone();
            }
        }
        at += 24 + page;
    }
    committed
}

/// `PRAGMA user_version` of the database `db` (with its `-wal` file), without SQLite: the 4 bytes at offset 60 of
/// page 1, taken from the WAL when it holds a newer copy of that page.
pub fn schema_version(db: &Path) -> Option<i64> {
    let wal_path = db.with_file_name(format!("{}-wal", db.file_name()?.to_string_lossy()));
    if let Ok(mut f) = open_file(&wal_path) {
        let mut wal = Vec::new();
        if Read::by_ref(&mut f).take(512 << 20).read_to_end(&mut wal).is_ok()
            && let Some(p) = wal_page_one(&wal)
            && p.len() >= 64
        {
            return Some(i64::from(u32_be(&p[60..64])));
        }
    }
    let mut f = open_file(db).ok()?;
    let mut head = [0u8; 100];
    f.read_exact(&mut head).ok()?;
    if &head[0..16] != b"SQLite format 3\0" {
        return None;
    }
    Some(i64::from(u32_be(&head[60..64])))
}

/// The owner of the data folder, which the files this program makes there are given to.
fn owner(dir: &Path) -> Option<(u32, u32)> {
    let m = fs::symlink_metadata(dir).ok()?;
    Some((m.uid(), m.gid()))
}

/// Copies `from` to `to` (both in `dir`), not following links; `to` is replaced when it is a file or a link.
fn copy_in(dir: &Path, from: &str, to: &str) -> io::Result<u64> {
    let mut src = open_file(&dir.join(from))?;
    let target = dir.join(to);
    match fs::symlink_metadata(&target) {
        Ok(m) if m.is_dir() => return Err(io::Error::new(io::ErrorKind::AlreadyExists, format!("{to} is a folder"))),
        Ok(_) => fs::remove_file(&target)?,
        Err(_) => {}
    }
    let mut out = OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&target)?;
    let n = io::copy(&mut src, &mut out)?;
    out.sync_all()?;
    if let Some((uid, gid)) = owner(dir) {
        let _ = std::os::unix::fs::fchown(&out, Some(uid), Some(gid));
    }
    Ok(n)
}

fn exists(dir: &Path, name: &str) -> bool {
    fs::symlink_metadata(dir.join(name)).is_ok_and(|m| m.is_file())
}

/// Copies the database of a stopped service to `icloud-vault-<from>.db` (with its WAL), as the website does before an
/// upgrade it asks for. Returns the file name and the schema version copied; `None` when there is no database.
pub fn back_up(dir: &Path, from: &str) -> io::Result<Option<(String, i64)>> {
    if !exists(dir, DB) {
        return Ok(None);
    }
    let name = format!("icloud-vault-{}.db", safe_version(from));
    let schema = schema_version(&dir.join(DB)).unwrap_or(0);
    copy_in(dir, DB, &name)?;
    let wal = format!("{DB}-wal");
    let backup_wal = format!("{name}-wal");
    if exists(dir, &wal) && fs::symlink_metadata(dir.join(&wal)).is_ok_and(|m| m.len() > 0) {
        copy_in(dir, &wal, &backup_wal)?;
    } else {
        let _ = fs::remove_file(dir.join(&backup_wal));
    }
    Ok(Some((name, schema)))
}

/// After a rollback: when the version that failed raised the schema above `backup_schema`, keeps its database as
/// `icloud-vault.db.failed-<to>` (with `-wal`, `-shm`) and puts `backup` back. Returns whether it did.
pub fn restore_if_changed(dir: &Path, backup: &str, backup_schema: i64, to: &str) -> io::Result<bool> {
    if !valid_backup_name(backup) || !exists(dir, backup) {
        return Ok(false);
    }
    let now = schema_version(&dir.join(DB));
    if now.is_none_or(|v| v <= backup_schema) {
        return Ok(false);
    }
    let failed = format!("{DB}.failed-{}", safe_version(to));
    for (name, kept) in
        [(DB.to_string(), failed.clone()), (format!("{DB}-wal"), format!("{failed}-wal")), (format!("{DB}-shm"), format!("{failed}-shm"))]
    {
        if fs::symlink_metadata(dir.join(&name)).is_ok() {
            if fs::symlink_metadata(dir.join(&kept)).is_ok_and(|m| !m.is_dir()) {
                fs::remove_file(dir.join(&kept))?;
            }
            fs::rename(dir.join(&name), dir.join(&kept))?;
        }
    }
    copy_in(dir, backup, DB)?;
    let backup_wal = format!("{backup}-wal");
    if exists(dir, &backup_wal) {
        copy_in(dir, &backup_wal, &format!("{DB}-wal"))?;
    }
    Ok(true)
}

/// Reads `upgrades/<id>/request.json` of the data folder without following a link at any step.
pub fn read_request(dir: &Path, id: &str) -> Option<serde_json::Value> {
    use std::ffi::CString;
    use std::os::fd::FromRawFd;
    use std::os::unix::ffi::OsStrExt;
    if !crate::jobs::valid_id(id) {
        return None;
    }
    let base = CString::new(dir.as_os_str().as_bytes()).ok()?;
    let dirflags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: plain open/openat calls on C strings we own; every descriptor is closed or owned by a File.
    unsafe {
        let d0 = libc::open(base.as_ptr(), dirflags);
        if d0 < 0 {
            return None;
        }
        let close = |fd: i32| {
            libc::close(fd);
        };
        let up = CString::new("upgrades").ok()?;
        let d1 = libc::openat(d0, up.as_ptr(), dirflags);
        close(d0);
        if d1 < 0 {
            return None;
        }
        let idc = CString::new(id).ok()?;
        let d2 = libc::openat(d1, idc.as_ptr(), dirflags);
        close(d1);
        if d2 < 0 {
            return None;
        }
        let req = CString::new("request.json").ok()?;
        let fd = libc::openat(d2, req.as_ptr(), libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK);
        close(d2);
        if fd < 0 {
            return None;
        }
        let mut f = File::from_raw_fd(fd);
        if !f.metadata().ok()?.is_file() {
            return None;
        }
        let mut buf = Vec::new();
        Read::by_ref(&mut f).take(1 << 20).read_to_end(&mut buf).ok()?;
        serde_json::from_slice(&buf).ok()
    }
}

/// The first-run setup code in `<data>/setup-code`, while it is there.
pub fn setup_code(dir: &Path) -> Option<String> {
    let mut f = open_file(&dir.join("setup-code")).ok()?;
    let mut buf = Vec::new();
    Read::by_ref(&mut f).take(128).read_to_end(&mut buf).ok()?;
    let code = String::from_utf8(buf).ok()?.trim().to_string();
    (!code.is_empty() && code.len() <= 64 && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).then_some(code)
}

/// Writes a minimal SQLite file with `user_version` set (tests only, and the stand-ins of the tests).
#[cfg(test)]
pub fn fake_db(path: &Path, user_version: u32) {
    let mut head = vec![0u8; 4096];
    head[0..16].copy_from_slice(b"SQLite format 3\0");
    head[16..18].copy_from_slice(&4096u16.to_be_bytes());
    head[60..64].copy_from_slice(&user_version.to_be_bytes());
    File::create(path).unwrap().write_all(&head).unwrap();
}

/// A WAL with one committed frame of page 1 carrying `user_version` (tests only).
#[cfg(test)]
pub fn fake_wal(path: &Path, user_version: u32, torn: bool) {
    let page = 4096usize;
    let mut wal = vec![0u8; 32];
    wal[0..4].copy_from_slice(&0x377f_0683u32.to_be_bytes());
    wal[4..8].copy_from_slice(&3_007_000u32.to_be_bytes());
    wal[8..12].copy_from_slice(&(page as u32).to_be_bytes());
    wal[16..20].copy_from_slice(&11u32.to_be_bytes());
    wal[20..24].copy_from_slice(&22u32.to_be_bytes());
    let s = wal_checksum(&wal[0..24], true, (0, 0));
    wal[24..28].copy_from_slice(&s.0.to_be_bytes());
    wal[28..32].copy_from_slice(&s.1.to_be_bytes());
    let mut frame = vec![0u8; 24];
    frame[0..4].copy_from_slice(&1u32.to_be_bytes());
    frame[4..8].copy_from_slice(&1u32.to_be_bytes());
    frame[8..12].copy_from_slice(&11u32.to_be_bytes());
    frame[12..16].copy_from_slice(&22u32.to_be_bytes());
    let mut data = vec![0u8; page];
    data[0..16].copy_from_slice(b"SQLite format 3\0");
    data[60..64].copy_from_slice(&user_version.to_be_bytes());
    let s = wal_checksum(&frame[0..8], true, s);
    let s = wal_checksum(&data, true, s);
    frame[16..20].copy_from_slice(&s.0.to_be_bytes());
    frame[20..24].copy_from_slice(&(if torn { s.1 ^ 1 } else { s.1 }).to_be_bytes());
    wal.extend_from_slice(&frame);
    wal.extend_from_slice(&data);
    fs::write(path, wal).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("icvq-db-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn reads_the_schema_version_through_the_wal() {
        let d = dir("schema");
        fake_db(&d.join(DB), 4);
        assert_eq!(schema_version(&d.join(DB)), Some(4));
        fake_wal(&d.join(format!("{DB}-wal")), 5, false);
        assert_eq!(schema_version(&d.join(DB)), Some(5), "the committed page in the WAL is newer");
        fake_wal(&d.join(format!("{DB}-wal")), 5, true);
        assert_eq!(schema_version(&d.join(DB)), Some(4), "a torn frame does not count");
        fs::write(d.join("not-a-db"), b"hello").unwrap();
        assert_eq!(schema_version(&d.join("not-a-db")), None);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn backs_up_and_restores() {
        let d = dir("restore");
        fake_db(&d.join(DB), 4);
        let (name, schema) = back_up(&d, "1.3.2").unwrap().unwrap();
        assert_eq!((name.as_str(), schema), ("icloud-vault-1.3.2.db", 4));
        // The new version changes the structure, then fails.
        fake_db(&d.join(DB), 5);
        fs::write(d.join(format!("{DB}-shm")), b"shm").unwrap();
        assert!(restore_if_changed(&d, &name, schema, "1.4.0").unwrap());
        assert_eq!(schema_version(&d.join(DB)), Some(4));
        assert_eq!(schema_version(&d.join("icloud-vault.db.failed-1.4.0")), Some(5));
        assert!(d.join("icloud-vault.db.failed-1.4.0-shm").exists());
        assert!(!d.join(format!("{DB}-shm")).exists());
        // Nothing changed: nothing is put back.
        assert!(!restore_if_changed(&d, &name, schema, "1.4.0").unwrap());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn links_in_the_data_folder_are_not_followed() {
        let d = dir("links");
        let secret = d.join("outside");
        fs::write(&secret, b"SQLite format 3\0secret").unwrap();
        std::os::unix::fs::symlink(&secret, d.join(DB)).unwrap();
        assert!(back_up(&d, "1.0.0").is_err() || back_up(&d, "1.0.0").unwrap().is_none());
        assert!(!d.join("icloud-vault-1.0.0.db").exists());
        std::os::unix::fs::symlink(&secret, d.join("setup-code")).unwrap();
        assert_eq!(setup_code(&d), None);
        assert_eq!(schema_version(&d.join(DB)), None);
        // The upgrade's request, through a linked folder.
        fs::create_dir_all(d.join("real/u1")).unwrap();
        fs::write(d.join("real/u1/request.json"), br#"{"backup":{"fileName":"icloud-vault-1.0.0.db"}}"#).unwrap();
        std::os::unix::fs::symlink(d.join("real"), d.join("upgrades")).unwrap();
        assert_eq!(read_request(&d, "u1"), None);
        fs::remove_file(d.join("upgrades")).unwrap();
        fs::rename(d.join("real"), d.join("upgrades")).unwrap();
        assert_eq!(read_request(&d, "u1").unwrap()["backup"]["fileName"], "icloud-vault-1.0.0.db");
        assert_eq!(read_request(&d, "../u1"), None);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn names() {
        assert!(valid_backup_name("icloud-vault-1.3.2.db"));
        assert!(valid_backup_name("icloud-vault-0.2.0-beta.1.db"));
        for bad in [
            "icloud-vault-.db",
            "icloud-vault-../x.db",
            "../icloud-vault-1.db",
            "icloud-vault-1.db/x",
            "other.db",
            "icloud-vault-.hidden.db",
        ] {
            assert!(!valid_backup_name(bad), "{bad}");
        }
        assert_eq!(safe_version("1.2.3/../x"), "1.2.3..x");
        assert_eq!(safe_version("../"), "unknown");
    }

    #[test]
    fn reads_the_setup_code() {
        let d = dir("code");
        assert_eq!(setup_code(&d), None);
        fs::write(d.join("setup-code"), "7KQ2-RM9X-HN3S\n").unwrap();
        assert_eq!(setup_code(&d).as_deref(), Some("7KQ2-RM9X-HN3S"));
        fs::write(d.join("setup-code"), "<script>").unwrap();
        assert_eq!(setup_code(&d), None);
        let _ = fs::remove_dir_all(&d);
    }
}
