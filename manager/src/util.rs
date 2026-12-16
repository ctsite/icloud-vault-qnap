//! Small helpers: time stamps, randomness, files written atomically, files read without following links,
//! percent-encoding.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Seconds since the Unix epoch.
pub fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Milliseconds since the Unix epoch.
pub fn now_millis() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// The current time as an RFC 3339 UTC string with whole seconds.
pub fn now_rfc3339() -> String {
    rfc3339(now_secs())
}

/// `secs` since the epoch as `YYYY-MM-DDTHH:MM:SSZ`.
pub fn rfc3339(secs: i64) -> String {
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let rem = secs.rem_euclid(86_400);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// `secs` since the epoch as `YYYYMMDD-HHMM` (file names).
pub fn file_stamp(secs: i64) -> String {
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let rem = secs.rem_euclid(86_400);
    format!("{y:04}{m:02}{d:02}-{:02}{:02}", rem / 3600, rem % 3600 / 60)
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parses an RFC 3339 time as Docker and GitHub write it (`2026-10-29T08:30:29.199553527Z`, `…+08:00`) into seconds
/// since the epoch. Fractions are dropped.
pub fn parse_rfc3339(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        rest = &frac[digits..];
    }
    let offset = match rest {
        "Z" | "z" => 0,
        _ if rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-')) && &rest[3..4] == ":" => {
            let oh: i64 = rest[1..3].parse().ok()?;
            let om: i64 = rest[4..6].parse().ok()?;
            let off = oh * 3600 + om * 60;
            if rest.starts_with('+') { off } else { -off }
        }
        _ => return None,
    };
    Some(days_from_civil(y, mo as u32, d as u32) * 86_400 + h * 3600 + mi * 60 + se - offset)
}

/// Docker's time stamps as RFC 3339 UTC with whole seconds; Docker's zero time (`0001-01-01T00:00:00Z`) is `None`.
pub fn docker_time(s: &str) -> Option<String> {
    let secs = parse_rfc3339(s)?;
    (secs > 0).then(|| rfc3339(secs))
}

/// `n` random bytes from the kernel.
pub fn random_bytes(n: usize) -> io::Result<Vec<u8>> {
    let mut buf = vec![0u8; n];
    File::open("/dev/urandom")?.read_exact(&mut buf)?;
    Ok(buf)
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether `a` and `b` are equal, in a time that does not depend on where they differ.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    // Keep the loop from being cut short by the optimiser.
    std::hint::black_box(diff) == 0
}

/// Writes `data` to `path` through a temporary file and a rename, so readers never see half a file.
pub fn write_atomic(path: &Path, data: &[u8], mode: u32) -> io::Result<()> {
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    let result = (|| {
        let _ = fs::remove_file(&tmp);
        let mut f = OpenOptions::new().write(true).create_new(true).mode(mode).custom_flags(libc::O_NOFOLLOW).open(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Opens a file for reading without following a link at its last component. A link there is an error.
pub fn open_nofollow(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)
}

/// Reads at most `limit` bytes of a regular file, not following a link at its last component; `None` when it cannot
/// be read, is not a regular file or is larger.
pub fn read_limited(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let f = open_nofollow(path).ok()?;
    if !f.metadata().ok()?.is_file() {
        return None;
    }
    let mut buf = Vec::new();
    f.take(limit + 1).read_to_end(&mut buf).ok()?;
    (buf.len() as u64 <= limit).then_some(buf)
}

/// Percent-encodes everything except RFC 3986 unreserved characters.
pub fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Decodes `%XX` escapes (and `+` as a space when `plus` is set); invalid escapes are kept as they are.
pub fn dec(s: &str, plus: bool) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let (Some(h), Some(l)) = ((b[i + 1] as char).to_digit(16), (b[i + 2] as char).to_digit(16))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
            continue;
        }
        out.push(if b[i] == b'+' && plus { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Parses a query string into (name, value) pairs.
pub fn parse_query(q: &str) -> Vec<(String, String)> {
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| match p.split_once('=') {
            Some((k, v)) => (dec(k, true), dec(v, true)),
            None => (dec(p, true), String::new()),
        })
        .collect()
}

/// Removes ANSI escape sequences (colours, cursor moves, window titles).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\u{1b}' {
            if c == '\u{9b}' {
                for n in it.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&n) {
                        break;
                    }
                }
                continue;
            }
            out.push(c);
            continue;
        }
        match it.next() {
            Some('[') => {
                for n in it.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&n) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(n) = it.next() {
                    if n == '\u{7}' {
                        break;
                    }
                    if n == '\u{1b}' {
                        if it.peek() == Some(&'\\') {
                            it.next();
                        }
                        break;
                    }
                }
            }
            Some('(' | ')' | '*' | '+') => {
                it.next();
            }
            _ => {}
        }
    }
    out
}

/// An environment variable that only debug builds read: the switches of the tests (stand-ins for QTS, GitHub and
/// the file system). A release build always gets `None`.
pub fn test_env(name: &str) -> Option<String> {
    env_when(cfg!(debug_assertions), name)
}

/// A non-empty environment variable when `debug` holds (a debug build), else `None` whatever the environment says.
fn env_when(debug: bool, name: &str) -> Option<String> {
    if debug { std::env::var(name).ok().filter(|v| !v.is_empty()) } else { None }
}

/// A number from a debug-only switch (`test_env`), else `default`.
pub fn test_number(name: &str, default: u64) -> u64 {
    test_env(name).and_then(|v| v.parse().ok()).unwrap_or(default)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_and_parses_times() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(1_794_482_400), "2026-11-12T11:20:00Z");
        assert_eq!(file_stamp(1_794_482_400), "20261112-1120");
        assert_eq!(parse_rfc3339("2026-11-12T11:20:00Z"), Some(1_794_482_400));
        assert_eq!(parse_rfc3339("2026-11-12T19:20:00.927633992+08:00"), Some(1_794_482_400));
        assert_eq!(docker_time("2026-10-29T08:30:29.199553527Z").as_deref(), Some("2026-10-29T08:30:29Z"));
        assert_eq!(docker_time("0001-01-01T00:00:00Z"), None);
        assert_eq!(parse_rfc3339("yesterday"), None);
        for secs in [951_782_400i64, 4_107_542_400, 1_709_164_800] {
            assert_eq!(parse_rfc3339(&rfc3339(secs)), Some(secs));
        }
    }

    #[test]
    fn decodes_queries() {
        assert_eq!(
            parse_query("path=%2Fshare%2FPhotos&tail=20"),
            vec![("path".into(), "/share/Photos".into()), ("tail".into(), "20".into())]
        );
        assert_eq!(dec("a+b%20c%zz%", true), "a b c%zz%");
        assert_eq!(enc("ghcr.io/ctsite/icloud-vault:1.0.0"), "ghcr.io%2Fctsite%2Ficloud-vault%3A1.0.0");
    }

    #[test]
    fn strips_ansi() {
        assert_eq!(strip_ansi("\u{1b}[37mINFO\u{1b}[39m ready"), "INFO ready");
        assert_eq!(strip_ansi("\u{1b}]0;title\u{7}text"), "text");
    }

    #[test]
    fn a_release_build_reads_no_switch() {
        // PATH is set in every test run; a release build sees nothing of it through the switches' reader.
        assert!(std::env::var("PATH").is_ok_and(|p| !p.is_empty()));
        assert_eq!(env_when(false, "PATH"), None);
        assert_eq!(env_when(true, "PATH"), std::env::var("PATH").ok());
        assert_eq!(test_env("PATH").is_some(), cfg!(debug_assertions));
    }

    #[test]
    fn compares_in_constant_time() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn does_not_follow_links() {
        let dir = std::env::temp_dir().join(format!("icvq-util-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("real"), b"secret").unwrap();
        std::os::unix::fs::symlink(dir.join("real"), dir.join("link")).unwrap();
        assert_eq!(read_limited(&dir.join("real"), 100).as_deref(), Some(&b"secret"[..]));
        assert_eq!(read_limited(&dir.join("link"), 100), None);
        assert_eq!(read_limited(&dir.join("real"), 3), None, "too large");
        // A link planted where an atomic write lands is replaced, not followed.
        std::os::unix::fs::symlink(dir.join("real"), dir.join("out")).unwrap();
        write_atomic(&dir.join("out"), b"new", 0o600).unwrap();
        assert_eq!(fs::read(dir.join("real")).unwrap(), b"secret");
        assert_eq!(fs::read(dir.join("out")).unwrap(), b"new");
        let _ = fs::remove_dir_all(&dir);
    }
}
