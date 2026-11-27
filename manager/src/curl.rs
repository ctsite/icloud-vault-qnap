//! HTTPS through QTS's own curl (`/sbin/curl`, with QTS's OpenSSL and certificate store), so this static program
//! needs no TLS of its own. Everything about a request goes to curl in a config file only root can read (`-K`), so
//! nothing of it shows in `ps`. Only HTTPS is spoken, redirects included; the tests' stand-ins (debug builds only) may
//! use plain HTTP on loopback.

use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// An answer: the HTTP status (0 when none came), the body (unless it went to a file) and the headers.
#[derive(Debug, Default)]
pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
    pub headers: Vec<(String, String)>,
    /// curl's own complaint when it could not get an answer.
    pub error: String,
}

impl Answer {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().rev().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

pub struct Request<'a> {
    pub url: &'a str,
    pub headers: Vec<(String, String)>,
    pub timeout: Duration,
    /// Writes the body here instead of returning it.
    pub output: Option<&'a Path>,
}

fn program() -> PathBuf {
    if let Some(p) = crate::util::test_env("ICVQ_CURL") {
        return PathBuf::from(p);
    }
    for p in ["/sbin/curl", "/usr/bin/curl", "/bin/curl"] {
        if Path::new(p).exists() {
            return PathBuf::from(p);
        }
    }
    PathBuf::from("curl")
}

/// Whether plain HTTP is allowed: only for the stand-ins of the tests, on loopback.
fn plain_allowed(url: &str) -> bool {
    cfg!(debug_assertions) && (url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:"))
}

/// `value` in double quotes for curl's config file.
fn quoted(value: &str) -> String {
    let mut out = String::from("\"");
    for c in value.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            '\n' | '\r' | '\t' => out.push(' '),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn config(req: &Request, headers: &Path) -> String {
    let mut c = String::new();
    let mut line = |k: &str, v: &str| c.push_str(&format!("{k} = {}\n", quoted(v)));
    line("url", req.url);
    line("max-time", &req.timeout.as_secs().max(1).to_string());
    line("connect-timeout", "10");
    line("dump-header", &headers.display().to_string());
    line("write-out", "%{http_code}");
    line("max-redirs", "5");
    line("user-agent", "icloud-vault-qnap");
    let protocols = if plain_allowed(req.url) { "=http,https" } else { "=https" };
    line("proto", protocols);
    line("proto-redir", protocols);
    for (k, v) in &req.headers {
        line("header", &format!("{k}: {v}"));
    }
    if let Some(out) = req.output {
        line("output", &out.display().to_string());
    }
    c.push_str("silent\nshow-error\nlocation\n");
    c
}

/// Headers of the last answer in a header dump (a followed redirect writes several).
fn last_headers(dump: &str) -> Vec<(String, String)> {
    let blocks: Vec<&str> = dump.split("\r\n\r\n").filter(|b| !b.trim().is_empty()).collect();
    let Some(last) = blocks.last() else { return Vec::new() };
    last.lines().skip(1).filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_string(), v.trim().to_string())).collect()
}

/// Sends `req`, calling `waiting` every half second while curl runs (a download's progress).
pub fn send(req: &Request, scratch: &Path, mut waiting: impl FnMut()) -> Answer {
    let _ = std::fs::create_dir_all(scratch);
    let token = format!("{}-{}", std::process::id(), crate::util::now_millis());
    let headers = scratch.join(format!("curl-{token}.headers"));
    let conf = scratch.join(format!("curl-{token}.conf"));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&conf)
        .and_then(|mut f| f.write_all(config(req, &headers).as_bytes()));
    if let Err(e) = written {
        return Answer { error: e.to_string(), ..Default::default() };
    }
    let child = Command::new(program())
        .arg("-K")
        .arg(&conf)
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => {
            let _ = std::fs::remove_file(&conf);
            return Answer { error: e.to_string(), ..Default::default() };
        }
    };
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let mut err = Vec::new();
        if let Some(s) = stdout.as_mut() {
            let _ = std::io::Read::read_to_end(s, &mut out);
        }
        if let Some(s) = stderr.as_mut() {
            let _ = std::io::Read::read_to_end(s, &mut err);
        }
        (out, err)
    });
    let deadline = Instant::now() + req.timeout + Duration::from_secs(15);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                waiting();
                std::thread::sleep(Duration::from_millis(500));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    let (stdout, stderr) = reader.join().unwrap_or_default();
    let _ = std::fs::remove_file(&conf);
    let dumped = std::fs::read_to_string(&headers).unwrap_or_default();
    let _ = std::fs::remove_file(&headers);
    // The body, then the status code curl writes after it.
    let digits = stdout.iter().rev().take_while(|b| b.is_ascii_digit()).count().min(3);
    let (body, code) = stdout.split_at(stdout.len() - digits);
    let status = std::str::from_utf8(code).ok().and_then(|c| c.parse().ok()).unwrap_or(0);
    Answer {
        status,
        body: body.to_vec(),
        headers: last_headers(&dumped),
        error: String::from_utf8_lossy(&stderr).trim().chars().take(500).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_config_carries_the_whole_request() {
        let req = Request {
            url: "https://api.github.com/repos/ctsite/icloud-vault/releases",
            headers: vec![("If-None-Match".into(), "\"abc\"".into())],
            timeout: Duration::from_secs(15),
            output: None,
        };
        let c = config(&req, Path::new("/tmp/h"));
        assert!(c.contains("url = \"https://api.github.com/repos/ctsite/icloud-vault/releases\"\n"));
        assert!(c.contains("header = \"If-None-Match: \\\"abc\\\"\"\n"));
        assert!(c.contains("proto = \"=https\"\n") && c.contains("proto-redir = \"=https\"\n"));
        assert!(c.contains("max-time = \"15\"\n"));
        let plain = Request { url: "http://example.com/x", headers: vec![], timeout: Duration::from_secs(1), output: None };
        assert!(config(&plain, Path::new("/tmp/h")).contains("proto = \"=https\""), "plain HTTP only for the tests' loopback");
    }

    #[test]
    fn reads_the_last_answers_headers() {
        let dump = "HTTP/1.1 302 Found\r\nLocation: https://x\r\n\r\nHTTP/1.1 200 OK\r\nETag: \"e1\"\r\nX-RateLimit-Remaining: 59\r\n\r\n";
        let h = last_headers(dump);
        let a = Answer { headers: h, ..Default::default() };
        assert_eq!(a.header("etag"), Some("\"e1\""));
        assert_eq!(a.header("x-ratelimit-remaining"), Some("59"));
        assert_eq!(a.header("location"), None);
    }
}
