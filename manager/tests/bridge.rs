//! The built management page against the real manager: a small web server that serves `web/dist` under
//! `/IcloudVault/` (with the package's headers) and runs the manager as a CGI for `/IcloudVault/api/`, as QTS's web
//! server does, with the stand-ins of tests/common around it. The page's full-stack tests start it
//! (web/playwright.manager.config.ts):
//!
//!   ICVQ_BRIDGE_PORT=4191 cargo test --test bridge -- --ignored --nocapture
//!
//! A browser has no QTS session, so the bridge signs every request in as `admin`. On the home network a device
//! answers at 192.168.1.40, and the NAS's resolver knows `vault.example.com`; the tests play the service's side of
//! the protocol through flag files (see `flags`).

mod common;

use common::*;
use serde_json::json;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const POLICY: &str = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn handle(env: &Env, dist: &Path, stream: std::net::TcpStream) {
    let mut r = BufReader::new(&stream);
    let mut line = String::new();
    if r.read_line(&mut line).is_err() {
        return;
    }
    let mut parts = line.split_whitespace();
    let (Some(method), Some(target)) = (parts.next(), parts.next()) else { return };
    let (method, target) = (method.to_string(), target.to_string());
    let mut headers: Vec<(String, String)> = Vec::new();
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).is_err() {
            return;
        }
        let h = h.trim_end().to_string();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    let len: usize = headers.iter().find(|(k, _)| k == "content-length").and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
    let mut body = vec![0u8; len];
    let _ = r.read_exact(&mut body);
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let mut out = &stream;
    if let Some(rest) = path.strip_prefix("/IcloudVault/api") {
        let mut pass: Vec<(&str, &str)> = headers
            .iter()
            .filter(|(k, _)| k.starts_with("x-icv-") || k == "origin" || k == "host")
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        pass.push(("cookie", "NAS_SID=admin"));
        let (status, head, answer) = env.cgi_full(&method, rest, query, &body, &pass);
        let mut res = format!("HTTP/1.1 {status} X\r\nConnection: close\r\nContent-Length: {}\r\n", answer.len());
        for l in head.lines().skip(1) {
            res.push_str(l);
            res.push_str("\r\n");
        }
        res.push_str("\r\n");
        let _ = out.write_all(res.as_bytes());
        let _ = out.write_all(&answer);
        return;
    }
    let file = match path.strip_prefix("/IcloudVault/") {
        Some("") => dist.join("index.html"),
        Some(p) if !p.contains("..") => dist.join(p),
        _ => dist.join("missing"),
    };
    match std::fs::read(&file) {
        Ok(bytes) => {
            let head = format!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\nContent-Type: {}\r\nContent-Security-Policy: {POLICY}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-cache\r\n\r\n",
                bytes.len(),
                content_type(&file.to_string_lossy())
            );
            let _ = out.write_all(head.as_bytes());
            let _ = out.write_all(&bytes);
        }
        Err(_) => {
            let _ = out.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        }
    }
}

#[test]
#[ignore = "serves the page for its full-stack tests; started by web/playwright.manager.config.ts"]
fn serve_the_page() {
    let port: u16 = std::env::var("ICVQ_BRIDGE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4191);
    let dist = std::env::var("ICVQ_BRIDGE_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web/dist"));
    assert!(dist.join("index.html").exists(), "build the page first (npm run build in web/)");
    let env = Arc::new(Env::new());
    // What the page will find: the release an install pulls, then (each time the tests ask) the service's update that
    // works and one that does not.
    env.docker.offer(&format!("{REPO}@{DIGEST_C}"), Image { setup_code: true, ..Image::good("0.1.4").schema(4) });
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5").schema(5));
    env.docker.offer(&format!("{REPO}@{DIGEST_B}"), Image::good("0.1.6").schema(6).health(Health::Exit(1, Duration::from_millis(300))));
    env.release_service("0.1.4", DIGEST_C, None);
    env.lan_device("192.168.1.40", "a4:83:e7:12:9c:01");
    // The NAS's resolver knows one name, pointed at the fixed address the tests give the website.
    env.dns(json!({ "vault.example.com": ["192.168.1.50"] }));
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("the port");
    println!("bridge: http://127.0.0.1:{port}/IcloudVault/");
    // The tests act through these paths: GitHub offers the next release, or the website asks for other ports (and
    // goes on a second later, once it has paused its syncs).
    let flags = env.clone();
    std::thread::spawn(move || {
        let next = flags.dir.join("next-release");
        let ports = flags.dir.join("ask-ports");
        let mut releases = [("0.1.5", DIGEST_A), ("0.1.6", DIGEST_B)].into_iter();
        loop {
            if next.exists() {
                let _ = std::fs::remove_file(&next);
                if let Some((version, digest)) = releases.next() {
                    flags.release_service(version, digest, None);
                }
            }
            if let Ok(text) = std::fs::read_to_string(&ports) {
                let _ = std::fs::remove_file(&ports);
                let asked: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
                let token = flags.token();
                let body = json!({ "id": "p1", "httpPort": asked["httpPort"], "httpsPort": asked["httpsPort"],
                                   "healthTimeoutSeconds": 120, "stopTimeoutSeconds": 90 });
                let (status, v) = flags.service(&token, "POST", "/network/ports", Some(body));
                println!("bridge: asked for ports: {status} {v}");
                std::thread::sleep(Duration::from_secs(1));
                let (status, v) = flags.service(&token, "POST", "/network/ports/p1/proceed", Some(json!({})));
                println!("bridge: proceeded: {status} {v}");
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
    println!("bridge: flags in {}", env.dir.display());
    let _ = std::fs::write(
        std::env::temp_dir().join(format!("icvq-bridge-{port}.json")),
        json!({ "next": env.dir.join("next-release"), "ports": env.dir.join("ask-ports") }).to_string(),
    );
    for stream in listener.incoming().flatten() {
        let env = env.clone();
        let dist = dist.clone();
        std::thread::spawn(move || handle(&env, &dist, stream));
    }
}
