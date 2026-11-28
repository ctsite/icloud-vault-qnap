//! The manager of Vault for iCloud for QNAP. One program, several uses:
//!
//! - CGI (when `GATEWAY_INTERFACE` is set): one request per process, published at `/IcloudVault/api` by QTS's
//!   administration web server: the page's API (`/v1/…`) and the service's upgrade protocol (`/service/v1/…`).
//! - `job-run <id>`: the detached worker of a background job.
//! - `resume`: run by the package's service script when QTS starts the package (closes a package upgrade, starts
//!   the next step of "upgrade everything").
//! - For an administrator's shell: `api <METHOD> <path> [json-body]`, `check-updates`, `--version`.

/// A Msg (see `msg.rs`): `msg!("Key with {name}", name = value)`. The key must be a string literal.
macro_rules! msg {
    ($key:literal $(,)?) => {
        $crate::msg::Msg::new($key)
    };
    ($key:literal, $($name:ident = $value:expr),+ $(,)?) => {
        $crate::msg::Msg::new($key)$(.arg(stringify!($name), $value))+
    };
}

mod api;
mod auth;
mod cgi;
mod config;
mod curl;
mod dbfile;
mod docker;
mod error;
mod folders;
mod http;
mod jobs;
mod msg;
mod net;
mod package;
mod protocol;
mod registry;
mod rules;
mod semver;
mod service;
mod store;
mod sys;
mod tasks;
mod updates;
mod util;

use std::io::Write;

pub const VERSION: &str = match option_env!("ICVQ_VERSION") {
    Some(v) if !v.is_empty() => v,
    _ => env!("CARGO_PKG_VERSION"),
};

/// This program's version; the tests may play a newer package (`ICVQ_TEST_VERSION`, debug builds only).
pub fn version() -> String {
    util::test_env("ICVQ_TEST_VERSION").unwrap_or_else(|| VERSION.to_string())
}

const USAGE: &str = "usage: icloud-vault-manager api <METHOD> <path> [json-body]
       icloud-vault-manager check-updates
       icloud-vault-manager resume
       icloud-vault-manager job-run <id>
       icloud-vault-manager --version";

fn main() {
    if std::env::var_os("GATEWAY_INTERFACE").is_some() {
        std::process::exit(cgi::run());
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["--version" | "-V" | "version"] => {
            println!("icloud-vault-manager {}", version());
            0
        }
        ["job-run", id] => tasks::worker(id),
        ["resume"] => package::resume(&store::Store::open()),
        ["resume-wait"] => package::resume_wait(&store::Store::open()),
        ["check-updates"] => {
            let store = store::Store::open();
            let c = updates::check(&store);
            println!("{}", serde_json::to_string_pretty(&c).unwrap_or_default());
            i32::from(c.error.is_some())
        }
        ["api", method, path, rest @ ..] if rest.len() <= 1 => cli_api(method, path, rest.first().copied().unwrap_or("")),
        _ => {
            eprintln!("{USAGE}");
            2
        }
    };
    std::process::exit(code);
}

/// Runs the page's router as the CGI does, without the session and request-forgery checks (an administrator's
/// shell is trusted).
fn cli_api(method: &str, path: &str, body: &str) -> i32 {
    let store = store::Store::open();
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let req = api::Req::new(method, path, query, body.as_bytes().to_vec());
    let result = api::route(&req, &store, "cli");
    let out = match &result {
        Ok(api::Reply::Json(_, v)) => serde_json::json!({ "ok": true, "data": v }),
        Ok(api::Reply::File { bytes, .. }) => {
            let _ = std::io::stdout().write_all(bytes);
            return 0;
        }
        Err(e) => e.to_json(),
    };
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{}", serde_json::to_string_pretty(&out).unwrap_or_default());
    if result.is_ok() { 0 } else { 1 }
}
