//! New versions of the service and of this package (docs/api.md, "GET /updates"): the GitHub releases of
//! `ctsite/icloud-vault` and `ctsite/icloud-vault-qnap`, asked only when the page asks (`POST /updates/check`),
//! anonymously, with the answer kept in `state/updates.json`.

use crate::curl::{self, Request};
use crate::msg::Msg;
use crate::semver::{Version, in_range};
use crate::service;
use crate::store::Store;
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

pub const SERVICE_REPO: &str = "ctsite/icloud-vault";
pub const PACKAGE_REPO: &str = "ctsite/icloud-vault-qnap";
const ARCH: &str = "x86_64";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ServiceRelease {
    pub version: String,
    pub published_at: String,
    pub notes_url: String,
    pub image: String,
    pub size_bytes: u64,
    pub requires_package: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PackageRelease {
    pub version: String,
    pub published_at: String,
    pub notes_url: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub sha256: String,
    /// Where the file is downloaded from (not shown to the page).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub url: String,
}

/// `state/updates.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Cache {
    pub checked_at: Option<String>,
    pub error: Option<Msg>,
    /// GitHub said the rate limit is reached: nothing is asked before this time (seconds since the epoch).
    pub retry_at: Option<i64>,
    pub service_etag: Option<String>,
    pub package_etag: Option<String>,
    pub service_releases: Vec<ServiceRelease>,
    pub package_releases: Vec<PackageRelease>,
    /// The download size of the image an install pulls, when the registry told it.
    pub default_image_size: Option<u64>,
}

pub fn cached(store: &Store) -> Cache {
    store.read("updates").unwrap_or_default()
}

fn api_base() -> String {
    util::test_env("ICVQ_GITHUB_API").unwrap_or_else(|| "https://api.github.com".into())
}

/// Where a package's file may come from: this repository's releases on GitHub.
pub fn download_allowed(url: &str) -> bool {
    if let Some(base) = util::test_env("ICVQ_GITHUB_DOWNLOADS") {
        return url.starts_with(&base);
    }
    url.starts_with(&format!("https://github.com/{PACKAGE_REPO}/releases/download/"))
}

/// The version of a release's tag (`v1.4.0`).
fn tag_version(r: &Value) -> Option<Version> {
    Version::parse(r["tag_name"].as_str()?.strip_prefix('v')?)
}

/// A published release (no drafts, no previews).
fn published(r: &Value) -> Option<Version> {
    if r["draft"].as_bool() == Some(true) || r["prerelease"].as_bool() == Some(true) {
        return None;
    }
    tag_version(r).filter(|v| !v.is_pre())
}

/// The value after `name:` on a line of the notes, without backticks.
fn notes_line(body: &str, name: &str) -> Option<String> {
    body.lines().find_map(|l| {
        let l = l.trim().trim_start_matches(['-', '*', ' ']);
        let (k, v) = l.split_once(':')?;
        k.trim().eq_ignore_ascii_case(name).then(|| v.trim().trim_matches('`').trim().to_string())
    })
}

/// The service's releases that can be installed from here: with an `Image:` line naming an allowed image by digest.
pub fn parse_service(list: &Value) -> Vec<ServiceRelease> {
    let mut out: Vec<ServiceRelease> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let v = published(r)?;
            let body = r["body"].as_str().unwrap_or("");
            let image = notes_line(body, "Image")?;
            service::allowed_image(&image)?;
            Some(ServiceRelease {
                version: v.to_string(),
                published_at: r["published_at"].as_str().unwrap_or("").to_string(),
                notes_url: r["html_url"].as_str().unwrap_or("").to_string(),
                image,
                size_bytes: 0,
                requires_package: notes_line(body, "Requires package").filter(|p| Version::parse(p).is_some()),
            })
        })
        .collect();
    out.sort_by(|a, b| Version::parse(&b.version).cmp(&Version::parse(&a.version)));
    out
}

/// The SHA-256 of a package file: GitHub's own digest of the asset, else a line of the notes
/// (`SHA-256: <hex>`, or `<hex>  <file name>` as `sha256sum` prints it).
fn sha256_of(r: &Value, asset: &Value, file: &str) -> Option<String> {
    let ok = |h: &str| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit());
    if let Some(h) = asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).filter(|h| ok(h)) {
        return Some(h.to_ascii_lowercase());
    }
    let body = r["body"].as_str().unwrap_or("");
    for line in body.lines() {
        let words: Vec<&str> = line.split_whitespace().map(|w| w.trim_matches('`')).collect();
        if words.len() >= 2 && ok(words[0]) && words[1..].iter().any(|w| w.trim_start_matches('*') == file) {
            return Some(words[0].to_ascii_lowercase());
        }
    }
    notes_line(body, "SHA-256").filter(|h| ok(h)).map(|h| h.to_ascii_lowercase())
}

/// The package's releases that carry the x86_64 file and its checksum.
pub fn parse_package(list: &Value) -> Vec<PackageRelease> {
    let mut out: Vec<PackageRelease> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let v = published(r)?;
            let file = format!("icloud-vault-qnap_{v}_{ARCH}.qpkg");
            let asset = r["assets"].as_array()?.iter().find(|a| a["name"].as_str() == Some(file.as_str()))?;
            let url = asset["browser_download_url"].as_str()?.to_string();
            if !download_allowed(&url) {
                return None;
            }
            Some(PackageRelease {
                version: v.to_string(),
                published_at: r["published_at"].as_str().unwrap_or("").to_string(),
                notes_url: r["html_url"].as_str().unwrap_or("").to_string(),
                sha256: sha256_of(r, asset, &file)?,
                size_bytes: asset["size"].as_u64().unwrap_or(0),
                file_name: file,
                url,
            })
        })
        .collect();
    out.sort_by(|a, b| Version::parse(&b.version).cmp(&Version::parse(&a.version)));
    out
}

/// What the page shows (`GET /updates`).
pub fn view(store: &Store, service_current: &str) -> Value {
    let c = cached(store);
    let pkg = package_available(&c);
    let svc = service_available(&c, service_current);
    let svc = svc.map(|s| json!(s));
    json!({
        "checkedAt": c.checked_at,
        "error": c.error,
        "package": { "current": crate::version(), "available": pkg.map(|p| json!(p)) },
        "service": { "current": service_current, "available": svc },
    })
}

pub fn package_available(c: &Cache) -> Option<PackageRelease> {
    let me = Version::parse(&crate::version())?;
    c.package_releases.iter().find(|r| Version::parse(&r.version).is_some_and(|v| v > me)).cloned().map(|mut r| {
        r.url.clear();
        r
    })
}

/// The release to download for a package upgrade (with its URL).
pub fn package_download(c: &Cache) -> Option<PackageRelease> {
    let me = Version::parse(&crate::version())?;
    c.package_releases.iter().find(|r| Version::parse(&r.version).is_some_and(|v| v > me)).cloned()
}

pub fn service_available(c: &Cache, current: &str) -> Option<ServiceRelease> {
    let cur = Version::parse(current);
    c.service_releases.iter().find(|r| Version::parse(&r.version).is_some_and(|v| cur.as_ref().is_none_or(|c| v > *c))).cloned()
}

/// Whether this package can run `release` now; else the package version it needs first.
pub fn needs_package(c: &Cache, release: &ServiceRelease) -> Option<String> {
    let me = Version::parse(&crate::version())?;
    if let Some(req) = &release.requires_package
        && Version::parse(req).is_some_and(|r| r > me)
    {
        return Some(req.clone());
    }
    if !in_range(service::SUPPORTED_IMAGES, &release.version) {
        return Some(package_available(c).map(|p| p.version).unwrap_or_else(|| release.requires_package.clone().unwrap_or_default()));
    }
    None
}

fn github_get(store: &Store, path: &str, etag: Option<&str>) -> curl::Answer {
    let url = format!("{}{path}", api_base());
    let mut headers =
        vec![("Accept".to_string(), "application/vnd.github+json".to_string()), ("X-GitHub-Api-Version".into(), "2022-11-28".into())];
    if let Some(e) = etag {
        headers.push(("If-None-Match".into(), e.to_string()));
    }
    curl::send(&Request { url: &url, headers, timeout: Duration::from_secs(6), output: None }, &store.run_dir(), || {})
}

enum Asked {
    Fresh(Value, Option<String>),
    Same,
    Limited(i64),
    Failed,
}

fn ask(store: &Store, repo: &str, etag: Option<&str>) -> Asked {
    let a = github_get(store, &format!("/repos/{repo}/releases?per_page=30"), etag);
    match a.status {
        200 => match serde_json::from_slice::<Value>(&a.body) {
            Ok(v) if v.is_array() => Asked::Fresh(v, a.header("etag").map(str::to_string)),
            _ => Asked::Failed,
        },
        304 => Asked::Same,
        403 | 429 if a.header("x-ratelimit-remaining") == Some("0") || a.header("retry-after").is_some() => {
            let reset = a.header("x-ratelimit-reset").and_then(|r| r.parse::<i64>().ok());
            let after = a.header("retry-after").and_then(|r| r.parse::<i64>().ok()).map(|s| util::now_secs() + s);
            Asked::Limited(reset.or(after).unwrap_or(util::now_secs() + 3600))
        }
        _ => Asked::Failed,
    }
}

/// `POST /updates/check`: asks GitHub (unless it said to wait), keeps the answer.
pub fn check(store: &Store) -> Cache {
    let mut c = cached(store);
    let now = util::now_secs();
    if let Some(at) = c.retry_at
        && at > now
    {
        c.error = Some(msg!("GitHub's rate limit was reached; checking again after {retryAt}", retryAt = util::rfc3339(at)));
        return c;
    }
    c.retry_at = None;
    let mut error: Option<Msg> = None;
    for (repo, is_service) in [(PACKAGE_REPO, false), (SERVICE_REPO, true)] {
        if error.is_some() {
            break;
        }
        let etag = if is_service { c.service_etag.clone() } else { c.package_etag.clone() };
        let have = if is_service { !c.service_releases.is_empty() } else { !c.package_releases.is_empty() };
        match ask(store, repo, etag.as_deref().filter(|_| have)) {
            Asked::Fresh(v, tag) => {
                if is_service {
                    let mut list = parse_service(&v);
                    // Keep the sizes already known.
                    for r in list.iter_mut() {
                        r.size_bytes = c.service_releases.iter().find(|o| o.image == r.image).map(|o| o.size_bytes).unwrap_or(0);
                    }
                    c.service_releases = list;
                    c.service_etag = tag;
                } else {
                    c.package_releases = parse_package(&v);
                    c.package_etag = tag;
                }
            }
            Asked::Same => {}
            Asked::Limited(at) => {
                c.retry_at = Some(at);
                error = Some(msg!("GitHub's rate limit was reached; checking again after {retryAt}", retryAt = util::rfc3339(at)));
            }
            Asked::Failed => error = Some(msg!("GitHub could not be reached")),
        }
    }
    // The download sizes of the newest release and of what an install pulls, from the registry.
    if let Some(r) = c.service_releases.first_mut()
        && r.size_bytes == 0
        && let Some((repo, digest)) = service::allowed_image(&r.image)
    {
        r.size_bytes = crate::registry::image_size(store, &repo, &digest).unwrap_or(0);
    }
    if c.default_image_size.is_none() {
        let (repo, reference) = service::default_reference();
        c.default_image_size = crate::registry::image_size(store, &repo, &reference);
    }
    c.error = error;
    c.checked_at = Some(util::now_rfc3339());
    let _ = store.write("updates", &c);
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    fn digest() -> String {
        format!("sha256:{}", "4f1c".repeat(16))
    }

    #[test]
    fn reads_the_services_releases() {
        let list = json!([
            { "tag_name": "v0.3.0-beta.1", "prerelease": true, "body": format!("Image: `ghcr.io/ctsite/icloud-vault@{}`", digest()) },
            { "tag_name": "v0.2.0", "published_at": "2026-11-20T08:00:00Z", "html_url": "https://github.com/ctsite/icloud-vault/releases/tag/v0.2.0",
              "body": format!("New.\n\n## Added\n- x\n\nImage: `ghcr.io/ctsite/icloud-vault@{}`\nRequires package: 0.2.0\n", digest()) },
            { "tag_name": "v0.1.5", "body": "No image line" },
            { "tag_name": "v0.1.4", "body": format!("Image: ghcr.io/someone/else@{}", digest()) },
            { "tag_name": "v0.1.3", "draft": true, "body": format!("Image: ghcr.io/ctsite/icloud-vault@{}", digest()) },
        ]);
        let r = parse_service(&list);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].version, "0.2.0");
        assert_eq!(r[0].image, format!("ghcr.io/ctsite/icloud-vault@{}", digest()));
        assert_eq!(r[0].requires_package.as_deref(), Some("0.2.0"));
        let c = Cache { service_releases: r, ..Default::default() };
        assert_eq!(service_available(&c, "0.1.0").unwrap().version, "0.2.0");
        assert!(service_available(&c, "0.2.0").is_none());
    }

    #[test]
    fn reads_the_packages_releases() {
        let sha = "9c41e2".repeat(10) + "b7d0";
        let list = json!([
            { "tag_name": "v9.2.0", "published_at": "2026-11-20T08:00:00Z", "html_url": "https://github.com/ctsite/icloud-vault-qnap/releases/tag/v9.2.0",
              "body": "Fixes.",
              "assets": [{ "name": "icloud-vault-qnap_9.2.0_x86_64.qpkg", "size": 2_100_000, "digest": format!("sha256:{sha}"),
                           "browser_download_url": "https://github.com/ctsite/icloud-vault-qnap/releases/download/v9.2.0/icloud-vault-qnap_9.2.0_x86_64.qpkg" }] },
            { "tag_name": "v9.1.0", "body": format!("{sha}  icloud-vault-qnap_9.1.0_x86_64.qpkg"),
              "assets": [{ "name": "icloud-vault-qnap_9.1.0_x86_64.qpkg", "size": 2,
                           "browser_download_url": "https://github.com/ctsite/icloud-vault-qnap/releases/download/v9.1.0/icloud-vault-qnap_9.1.0_x86_64.qpkg" }] },
            { "tag_name": "v9.0.0", "body": "no checksum",
              "assets": [{ "name": "icloud-vault-qnap_9.0.0_x86_64.qpkg", "size": 2,
                           "browser_download_url": "https://github.com/ctsite/icloud-vault-qnap/releases/download/v9.0.0/icloud-vault-qnap_9.0.0_x86_64.qpkg" }] },
            { "tag_name": "v8.9.0", "body": format!("SHA-256: {sha}"),
              "assets": [{ "name": "icloud-vault-qnap_8.9.0_x86_64.qpkg", "size": 2, "browser_download_url": "https://evil.example/x.qpkg" }] },
        ]);
        let r = parse_package(&list);
        let versions: Vec<&str> = r.iter().map(|p| p.version.as_str()).collect();
        assert_eq!(versions, ["9.2.0", "9.1.0"]);
        assert_eq!(r[0].sha256, sha);
        assert_eq!(r[1].sha256, sha);
        let c = Cache { package_releases: r, ..Default::default() };
        let a = package_available(&c).unwrap();
        assert_eq!(a.version, "9.2.0");
        assert!(a.url.is_empty(), "the page does not get the URL");
        assert!(package_download(&c).unwrap().url.starts_with("https://github.com/ctsite/icloud-vault-qnap/releases/download/"));
    }

    #[test]
    fn a_release_may_need_a_newer_package() {
        let c = Cache::default();
        let r = ServiceRelease { version: "0.1.5".into(), requires_package: Some("99.0.0".into()), ..Default::default() };
        assert_eq!(needs_package(&c, &r).as_deref(), Some("99.0.0"));
        let r = ServiceRelease { version: "0.1.5".into(), requires_package: None, ..Default::default() };
        assert_eq!(needs_package(&c, &r), None, "inside the supported range");
        let r = ServiceRelease { version: "5.0.0".into(), requires_package: None, ..Default::default() };
        assert!(needs_package(&c, &r).is_some(), "outside the supported range");
    }

    #[test]
    fn notes_lines() {
        assert_eq!(notes_line("a\nImage: `x@y`\n", "image").as_deref(), Some("x@y"));
        assert_eq!(notes_line("- Requires package: 1.2.0", "Requires package").as_deref(), Some("1.2.0"));
        assert_eq!(notes_line("nothing", "Image"), None);
    }
}
