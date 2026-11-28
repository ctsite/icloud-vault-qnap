//! The NAS around the program: QTS's settings (read from its own files, never changed), the users, the ports that
//! are listened on, the install folder, other programs (always run with an argv, never through a shell).
//!
//! Every file of the host is reached through `host()`, so the tests can put a whole `/share`, `/etc` and `/proc` of
//! their own under a scratch folder (`ICVQ_ROOT`, debug builds only).

use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

/// Where the host's files are: `/` on the NAS, a scratch folder in the tests.
fn root() -> Option<String> {
    crate::util::test_env("ICVQ_ROOT")
}

/// A path of the host as this process reaches it.
pub fn host(p: &str) -> PathBuf {
    match root() {
        Some(r) => PathBuf::from(format!("{}{}", r.trim_end_matches('/'), p)),
        None => PathBuf::from(p),
    }
}

/// The host path for a real path this process found (the inverse of `host()`); `None` when it is outside the root.
pub fn unhost(real: &Path) -> Option<String> {
    let s = real.to_string_lossy().to_string();
    match root() {
        Some(r) => {
            // The scratch root itself may be reached through a link (macOS puts temporary folders under /private).
            let r = std::fs::canonicalize(&r).map(|p| p.to_string_lossy().to_string()).unwrap_or(r);
            let r = r.trim_end_matches('/');
            if s == r {
                return Some("/".into());
            }
            s.strip_prefix(r).filter(|rest| rest.starts_with('/')).map(str::to_string)
        }
        None => Some(s),
    }
}

/// Runs `program` with `args` (no shell), returns its exit status and its standard output followed by its standard
/// error, within `limit`.
pub fn run(program: &Path, args: &[&str], limit: Duration) -> Option<(i32, Vec<u8>)> {
    let (code, mut out, err) = run_split(program, args, limit)?;
    out.extend_from_slice(&err);
    Some((code, out))
}

/// Runs `program` with `args` (no shell), returns its exit status, standard output and standard error within
/// `limit`.
pub fn run_split(program: &Path, args: &[&str], limit: Duration) -> Option<(i32, Vec<u8>, Vec<u8>)> {
    let mut child = Command::new(program)
        .args(args)
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let mut stderr = child.stderr.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let errors = std::thread::spawn(move || {
            let mut err = Vec::new();
            let _ = std::io::Read::read_to_end(&mut stderr, &mut err);
            err
        });
        let mut out = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stdout, &mut out);
        let err = errors.join().unwrap_or_default();
        let _ = tx.send((out, err));
    });
    match rx.recv_timeout(limit) {
        Ok((out, err)) => Some((child.wait().ok()?.code().unwrap_or(-1), out, err)),
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            None
        }
    }
}

/// A value of an ini file as QTS writes them (`[Section]`, `Key = value`), compared without case like `getcfg`.
pub fn ini_get(text: &str, section: &str, key: &str) -> Option<String> {
    let mut inside = false;
    for line in text.lines() {
        let line = line.trim();
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            inside = name.trim().eq_ignore_ascii_case(section);
            continue;
        }
        if !inside {
            continue;
        }
        if let Some((k, v)) = line.split_once('=')
            && k.trim().eq_ignore_ascii_case(key)
        {
            let v = v.trim().to_string();
            return (!v.is_empty()).then_some(v);
        }
    }
    None
}

/// A QTS setting from `/etc/config/uLinux.conf`.
pub fn qts_setting(section: &str, key: &str) -> Option<String> {
    let text = std::fs::read_to_string(host("/etc/config/uLinux.conf")).ok()?;
    ini_get(&text, section, key)
}

/// The NAS time zone as an IANA name (`Asia/Taipei`); `UTC` when it cannot be read.
pub fn timezone() -> String {
    let tz = qts_setting("System", "Time Zone").unwrap_or_default();
    let ok = !tz.is_empty() && tz.len() <= 64 && tz.bytes().all(|c| c.is_ascii_alphanumeric() || b"/_+-".contains(&c));
    if ok { tz } else { "UTC".into() }
}

/// The port of QTS's administration web server (HTTP).
pub fn qts_http_port() -> u16 {
    qts_setting("System", "Web Access Port").and_then(|p| p.parse().ok()).unwrap_or(8080)
}

/// The port of QTS's administration web server (HTTPS).
pub fn qts_https_port() -> u16 {
    qts_setting("Stunnel", "Port").and_then(|p| p.parse().ok()).unwrap_or(443)
}

pub fn hostname() -> String {
    if let Some(h) = crate::util::test_env("ICVQ_HOSTNAME") {
        return h;
    }
    let mut buf = [0u8; 256];
    // SAFETY: the buffer is valid for its length; gethostname writes at most that many bytes.
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
    if rc != 0 {
        return String::new();
    }
    let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).into_owned()
}

/// The install folder: the parent of the folder holding the executable (`<Install_Path>/bin/<program>`).
pub fn install_root() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    Some(exe.parent()?.parent()?.to_path_buf())
}

/// Free bytes of the file system `path` is on.
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: a zeroed statvfs is a valid out-parameter; the path is a valid C string.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    #[allow(clippy::unnecessary_cast)]
    Some(st.f_bavail as u64 * st.f_frsize as u64)
}

/// Memory the kernel says is available for new programs (`MemAvailable`).
pub fn available_memory() -> Option<u64> {
    let text = std::fs::read_to_string(host("/proc/meminfo")).ok()?;
    let line = text.lines().find(|l| l.starts_with("MemAvailable:"))?;
    let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb * 1024)
}

// ---------------------------------------------------------------------------------------------------------------
// Users

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NasUser {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
    pub group: String,
    pub admin: bool,
}

/// Accounts of QTS that are not people.
const SYSTEM_NAMES: [&str; 8] = ["guest", "httpdusr", "sshd", "nobody", "daemon", "mysql", "squid", "_apt"];

/// QTS users that can sign in, `admin` first: `admin` (uid 0) and every account with uid 500–65533 that is not a
/// system account. The primary group is named from `/etc/group`.
pub fn users_from(passwd: &str, group: &str) -> Vec<NasUser> {
    let groups: BTreeMap<u32, String> = group
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            Some((f.get(2)?.parse().ok()?, f.first()?.to_string()))
        })
        .collect();
    let admins: BTreeSet<String> = group
        .lines()
        .filter(|l| l.starts_with("administrators:"))
        .flat_map(|l| l.rsplit(':').next().unwrap_or("").split(',').map(str::to_string).collect::<Vec<_>>())
        .filter(|n| !n.is_empty())
        .collect();
    let mut out: Vec<NasUser> = passwd
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            if f.len() < 7 {
                return None;
            }
            let (name, uid, gid) = (f[0], f[2].parse::<u32>().ok()?, f[3].parse::<u32>().ok()?);
            let person = (name == "admin" && uid == 0) || ((500..65534).contains(&uid) && !SYSTEM_NAMES.contains(&name));
            if !person || name.is_empty() || name.contains(['/', ' ']) {
                return None;
            }
            Some(NasUser {
                name: name.to_string(),
                uid,
                gid,
                group: groups.get(&gid).cloned().unwrap_or_else(|| gid.to_string()),
                admin: uid == 0 || admins.contains(name),
            })
        })
        .collect();
    out.sort_by(|a, b| (a.uid != 0).cmp(&(b.uid != 0)).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

pub fn users() -> Vec<NasUser> {
    let passwd = std::fs::read_to_string(host("/etc/passwd")).unwrap_or_default();
    let group = std::fs::read_to_string(host("/etc/group")).unwrap_or_default();
    users_from(&passwd, &group)
}

// ---------------------------------------------------------------------------------------------------------------
// Ports

/// Listening TCP ports in a `/proc/net/tcp` file, with the socket's inode.
pub fn listening_in(table: &str) -> Vec<(u16, u64)> {
    table
        .lines()
        .skip(1)
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.get(3) != Some(&"0A") {
                return None;
            }
            let port = u16::from_str_radix(f.get(1)?.rsplit(':').next()?, 16).ok()?;
            let inode = f.get(9)?.parse().ok()?;
            Some((port, inode))
        })
        .collect()
}

/// The name of the program that holds socket `inode`, when it can be found.
fn socket_owner(inode: u64) -> Option<String> {
    let want = format!("socket:[{inode}]");
    for e in std::fs::read_dir(host("/proc")).ok()?.flatten() {
        let pid = e.file_name().to_string_lossy().to_string();
        if !pid.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(fds) = std::fs::read_dir(e.path().join("fd")) else { continue };
        for fd in fds.flatten() {
            if std::fs::read_link(fd.path()).is_ok_and(|t| t.to_string_lossy() == want) {
                let comm = std::fs::read_to_string(e.path().join("comm")).unwrap_or_default();
                let comm = comm.trim().to_string();
                return (!comm.is_empty()).then_some(comm);
            }
        }
    }
    None
}

/// Who listens on `port` on the NAS: `None` when nobody does, else the program's name when it is known.
pub fn listener(port: u16) -> Option<Option<String>> {
    let mut found = None;
    for f in ["/proc/net/tcp", "/proc/net/tcp6"] {
        let table = std::fs::read_to_string(host(f)).unwrap_or_default();
        if let Some((_, inode)) = listening_in(&table).into_iter().find(|(p, _)| *p == port) {
            found = Some(inode);
            break;
        }
    }
    found.map(socket_owner)
}

/// Programs of QTS itself: a port they hold is "QTS uses this port".
pub fn is_qts_program(name: &str) -> bool {
    const QTS: [&str; 16] = [
        "apache_proxy",
        "apache_proxys",
        "apache",
        "_thttpd_",
        "thttpd",
        "stunnel",
        "smbd",
        "nmbd",
        "sshd",
        "proftpd",
        "afpd",
        "nginx",
        "qsyncsrv",
        "mysqld",
        "rsyncd",
        "nfsd",
    ];
    QTS.contains(&name) || name.starts_with("qnap") || name.starts_with("hal_")
}

/// Ports QTS itself uses or keeps for its services, whether or not something listens on them now.
pub fn qts_ports() -> BTreeSet<u16> {
    let mut p: BTreeSet<u16> = [21, 22, 80, 139, 443, 445, 548, 3306, 8080, 8081, 58080].into_iter().collect();
    p.insert(qts_http_port());
    p.insert(qts_https_port());
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_qts_ini_files() {
        let text = "[System]\nVersion = 5.2.0\nTime Zone = Asia/Taipei\nWeb Access Port = 8080\n[Stunnel]\nPort = 443\nEnable = 1\n";
        assert_eq!(ini_get(text, "system", "time zone").as_deref(), Some("Asia/Taipei"));
        assert_eq!(ini_get(text, "Stunnel", "Port").as_deref(), Some("443"));
        assert_eq!(ini_get(text, "System", "Port"), None, "keys belong to their section");
    }

    #[test]
    fn lists_people_admin_first() {
        let passwd = "admin:x:0:0:administrator:/share/homes/admin:/bin/sh\n\
                      guest:x:65534:65534:guest:/tmp:/bin/sh\n\
                      httpdusr:x:99:0:Apache httpd user:/tmp:/bin/sh\n\
                      photos:x:1001:100:,,,:/share/homes/photos:/bin/sh\n\
                      anna:x:1000:100:,,,:/share/homes/anna:/bin/sh\n\
                      broken line\n";
        let group = "administrators:x:0:admin,anna\neveryone:x:100:admin,photos,anna\nguest:x:65534:guest\n";
        let u = users_from(passwd, group);
        let names: Vec<&str> = u.iter().map(|u| u.name.as_str()).collect();
        assert_eq!(names, ["admin", "anna", "photos"]);
        assert_eq!(u[2], NasUser { name: "photos".into(), uid: 1001, gid: 100, group: "everyone".into(), admin: false });
        assert!(u[0].admin && u[1].admin);
    }

    #[test]
    fn finds_listening_ports() {
        let table = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0\n\
   1: 0100007F:E2B4 0100007F:1F90 01 00000000:00000000 00:00000000 00000000     0        0 22222 1 0000000000000000 100 0 0 10 0\n";
        assert_eq!(listening_in(table), vec![(8080, 12345)]);
    }
}
