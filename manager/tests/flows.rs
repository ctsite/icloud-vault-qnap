//! The manager end to end: the program run as QTS's web server runs it, against stand-ins of Docker, QTS's sign-in
//! and GitHub (tests/common).

mod common;

use common::*;
use serde_json::{Value, json};
use std::time::Duration;

// ---------------------------------------------------------------------------------------------------------------
// Requests

#[test]
fn only_qts_administrators_get_in() {
    let env = Env::new();
    let (status, v) = env.page_as("nobody", "GET", "/session", None);
    assert_eq!((status, v["error"]["code"].as_str()), (401, Some("auth_required")));
    let (status, v) = env.page_as("user", "GET", "/session", None);
    assert_eq!((status, v["error"]["code"].as_str()), (403, Some("admin_required")));
    assert_eq!(v["error"]["msg"]["key"], "Only QTS administrators can manage Vault for iCloud");
    let (status, v) = env.page("GET", "/session", None);
    assert_eq!(status, 200, "{v}");
    let d = &v["data"];
    assert_eq!(d["user"], "admin");
    assert_eq!(d["manager"]["protocol"], 1);
    assert_eq!(d["manager"]["defaultImage"], "0.1.1");
    assert_eq!(d["nas"]["timezone"], "Asia/Taipei");
    assert_eq!(d["docker"]["ok"], true);
    // QTS does not answer.
    env.set_var("ICVQ_QTS_AUTH", "127.0.0.1:9");
    let (status, v) = env.page_as("other", "GET", "/session", None);
    assert_eq!((status, v["error"]["code"].as_str()), (503, Some("qts_unavailable")));
}

#[test]
fn requests_from_elsewhere_are_refused() {
    let env = Env::new();
    // No X-Icv-Request.
    let (status, _, body) = env.cgi_full("POST", "/v1/service/start", "", b"", &[("cookie", "NAS_SID=admin")]);
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!((status, v["error"]["code"].as_str()), (403, Some("missing_header")));
    // Another origin.
    let (status, _, body) = env.cgi_full(
        "POST",
        "/v1/service/start",
        "",
        b"",
        &[("cookie", "NAS_SID=admin"), ("x-icv-request", "1"), ("origin", "http://evil.example")],
    );
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!((status, v["error"]["code"].as_str()), (403, Some("bad_origin")));
    // A bearer token does not open the page's API, a session does not open the service's.
    let (status, _, _) = env.cgi_full("GET", "/v1/session", "", b"", &[("authorization", "Bearer abc")]);
    assert_eq!(status, 401);
    let (status, _, body) = env.cgi_full("GET", "/service/v1/info", "", b"", &[("cookie", "NAS_SID=admin")]);
    assert_eq!((status, String::from_utf8_lossy(&body).to_string()), (401, r#"{"code":"unauthorized"}"#.to_string()));
    // Paths and methods.
    assert_eq!(env.page("GET", "/nothing", None).0, 404);
    let (status, v) = env.page("GET", "/upgrades", None);
    assert_eq!((status, v["error"]["code"].as_str()), (405, Some("method_not_allowed")));
    // Too large, not JSON.
    let big = vec![b' '; 70 * 1024];
    let (status, _, _) = env.cgi_full("POST", "/v1/check/port", "", &big, &[("cookie", "NAS_SID=admin"), ("x-icv-request", "1")]);
    assert_eq!(status, 400);
    let (status, _, _) = env.cgi_full("POST", "/v1/check/port", "", b"{nope", &[("cookie", "NAS_SID=admin"), ("x-icv-request", "1")]);
    assert_eq!(status, 400);
    // Every answer says not to keep it.
    let (_, head, _) = env.cgi_full("GET", "/v1/session", "", b"", &[("cookie", "NAS_SID=admin")]);
    assert!(head.contains("Cache-Control: no-store"));
}

#[test]
fn docker_down_is_a_state_of_the_page() {
    let env = Env::new();
    env.set_var("ICVQ_DOCKER_SOCK", "/nonexistent/docker.sock");
    let (status, v) = env.page("GET", "/session", None);
    assert_eq!(status, 200);
    assert_eq!(v["data"]["docker"]["ok"], false);
    let (status, v) = env.page("GET", "/service", None);
    assert_eq!((status, v["error"]["code"].as_str()), (503, Some("docker_unavailable")));
}

// ---------------------------------------------------------------------------------------------------------------
// The wizard's helpers

#[test]
fn folders_users_and_ports() {
    let env = Env::new();
    let (_, v) = env.page("GET", "/fs", None);
    let names: Vec<&str> = v["data"]["dirs"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Container", "Photos"], "the volume's folder is left out at /share");
    assert_eq!(v["data"]["parent"], Value::Null);
    let (_, v) = env.page("GET", "/fs?path=%2Fshare%2FPhotos", None);
    assert_eq!(v["data"]["dirs"][0], json!({ "name": "iCloud", "path": "/share/Photos/iCloud", "selectable": true }));
    assert_eq!(v["data"]["parent"], "/share");
    assert!(v["data"]["freeBytes"].as_u64().is_some());
    let (status, v) = env.page("GET", "/fs?path=%2Fshare%2FCACHEDEV1_DATA%2F.qpkg", None);
    assert_eq!((status, v["error"]["fields"]["path"]["key"].as_str()), (422, Some("System folders can't be used")));
    assert_eq!(env.page("GET", "/fs?path=%2Fshare%2FNope", None).0, 404);

    let (status, v) = env.page("POST", "/fs/mkdir", Some(json!({ "path": "/share/Photos/New" })));
    assert_eq!((status, v["data"]["path"].as_str()), (200, Some("/share/Photos/New")));
    assert!(env.root.join("share/CACHEDEV1_DATA/Photos/New").is_dir());
    let (status, v) = env.page("POST", "/fs/mkdir", Some(json!({ "path": "/share/Photos/New" })));
    assert_eq!((status, v["error"]["fields"]["path"]["key"].as_str()), (422, Some("A folder with this name already exists")));
    let (status, v) = env.page("POST", "/fs/mkdir", Some(json!({ "path": "/share/Photos/.hidden" })));
    assert_eq!((status, v["error"]["fields"]["path"]["key"].as_str()), (422, Some("A folder name can't contain / or start with a dot")));

    let (_, v) = env.page("GET", "/nas/users", None);
    assert_eq!(
        v["data"]["users"],
        json!([
            { "name": "admin", "uid": 0, "gid": 0, "group": "administrators", "admin": true },
            { "name": "photos", "uid": 1001, "gid": 100, "group": "everyone", "admin": false },
        ])
    );

    let port = |p: i64| env.page("POST", "/check/port", Some(json!({ "port": p }))).1["data"].clone();
    assert_eq!(port(80)["valid"], false);
    assert_eq!(port(8080)["usedBy"]["kind"], "qts");
    assert_eq!(port(9000)["usedBy"], json!({ "kind": "process", "name": null }));
    assert_eq!(port(8484)["msg"]["key"], "This port is free");
    env.docker.other_container("homebridge", 8581);
    assert_eq!(port(8581)["usedBy"], json!({ "kind": "container", "name": "homebridge" }));

    // The folder notes: a missing folder whose parent exists is fine; an existing data folder is noted.
    let (_, v) = env.page("POST", "/check/folders", Some(json!({ "config": env.config() })));
    assert_eq!(v["data"]["fields"], json!({}), "{v}");
    let data = env.root.join("share/CACHEDEV1_DATA/Container/old");
    std::fs::create_dir_all(&data).unwrap();
    fake_db(&data.join("icloud-vault.db"), 4);
    fake_db(&data.join("icloud-vault-0.1.3.db"), 4);
    let mut cfg = env.config();
    cfg["folders"]["data"] = json!("/share/Container/old");
    cfg["folders"]["cache"] = json!("/share/Container/old/cache");
    let (_, v) = env.page("POST", "/check/folders", Some(json!({ "config": cfg })));
    assert_eq!(v["data"]["fields"]["folders.cache"]["level"], "error");
    cfg["folders"]["cache"] = json!("/share/Container/cache");
    let (_, v) = env.page("POST", "/check/folders", Some(json!({ "config": cfg })));
    assert_eq!(v["data"]["fields"]["folders.data"]["msg"]["args"]["version"], "0.1.3");
    cfg["folders"]["photos"][0]["host"] = json!("/share/Nowhere/x");
    let (_, v) = env.page("POST", "/check/folders", Some(json!({ "config": cfg })));
    assert_eq!(
        v["data"]["fields"]["folders.photos.0.host"]["msg"]["key"],
        "This folder does not exist, and neither does the folder above it"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// Install, settings, start and stop

#[test]
fn installs_the_container() {
    let env = Env::new();
    let (_, v) = env.page("GET", "/service", None);
    let d = &v["data"];
    assert_eq!(d["installed"], false);
    assert_eq!(d["defaults"]["folders"]["data"], "/share/Container/icloud-vault/data");
    assert_eq!(d["defaults"]["folders"]["photos"], json!([{ "host": "/share/Container/icloud-vault/icloud", "container": "/icloud" }]));
    assert_eq!(d["defaults"]["user"]["name"], "photos");
    assert_eq!(
        (
            d["defaults"]["network"]["mode"].as_str(),
            d["defaults"]["network"]["httpPort"].as_u64(),
            d["defaults"]["network"]["nasHttpsPort"].as_u64()
        ),
        (Some("nas"), Some(8484), Some(8485))
    );
    assert_eq!(d["defaults"]["network"]["iface"], "bond0", "the default network, for an own address");
    let mac = d["defaults"]["network"]["mac"].as_str().unwrap().to_string();
    assert!(mac.starts_with("02:42:"), "{mac}");
    assert_eq!(env.page("GET", "/service", None).1["data"]["defaults"]["network"]["mac"], mac.as_str(), "made once and kept");
    assert_eq!(d["image"]["reference"], "ghcr.io/ctsite/icloud-vault:0.1.1");

    let job = env.install();
    assert_eq!(job["kind"], "install");
    assert_eq!(
        step_statuses(&job),
        [
            ("folders".into(), "done".into()),
            ("download".into(), "done".into()),
            ("create".into(), "done".into()),
            ("verify".into(), "done".into())
        ]
    );
    assert_eq!(job["steps"][0]["detail"]["key"], "Created {count} folders");
    assert_eq!(job["steps"][3]["detail"]["key"], "Passed the health check in {seconds} seconds");
    assert_eq!(job["result"], json!({ "version": "0.1.1" }));
    let keys = log_keys(&job);
    assert_eq!(keys.first().map(String::as_str), Some("Installing Vault for iCloud {version}"));
    assert_eq!(keys.last().map(String::as_str), Some("Done"));

    let body = &env.docker.creates()[0];
    let env_list: Vec<&str> = body["Env"].as_array().unwrap().iter().map(|e| e.as_str().unwrap()).collect();
    for e in ["PUID=1001", "PGID=100", "TZ=Asia/Taipei", "ICV_BACKUP_ROOTS=/icloud", "ICV_HTTP_PORT=8484", "ICV_HTTPS_PORT=8485"] {
        assert!(env_list.contains(&e), "{e} in {env_list:?}");
    }
    assert!(!env_list.iter().any(|e| e.starts_with("ICV_PUBLIC_") || e.starts_with("ICV_CERT_DIRS=")), "{env_list:?}");
    assert!(env_list.contains(&"ICV_QPKG_MANAGER_URL=http://172.29.0.1:8080/IcloudVault/api/service/v1"), "{env_list:?}");
    let token = env.token();
    assert!(token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(body["HostConfig"]["PortBindings"]["8484/tcp"], json!([{ "HostPort": "8484" }]));
    assert_eq!(body["HostConfig"]["PortBindings"]["8485/tcp"], json!([{ "HostPort": "8485" }]), "HTTPS too, before it is on");
    assert_eq!(body["HostConfig"]["RestartPolicy"]["Name"], "unless-stopped");
    assert_eq!(
        body["HostConfig"]["Mounts"][0],
        json!({ "Type": "bind", "Source": "/share/Container/icloud-vault/data", "Target": "/data" })
    );
    assert_eq!(body["Labels"]["icloud-vault-qnap.managed"], "1");

    let (_, v) = env.page("GET", "/service", None);
    let d = &v["data"];
    assert_eq!(d["installed"], true);
    assert_eq!(d["container"]["status"], "running");
    assert_eq!(d["container"]["version"], "0.1.1");
    assert_eq!(d["container"]["daemon"], "system-docker");
    assert_eq!(d["config"]["user"], json!({ "name": "photos", "uid": 1001, "gid": 100 }));
    assert_eq!(d["setupCode"], "7KQ2-RM9X-HN3S");
    assert_eq!(d["job"], Value::Null);
    assert_eq!(d["address"], json!({ "ip": null, "since": null, "moved": null, "network": null }), "the page's own host");
    assert_eq!(d["https"], Value::Null);

    // Once more: the container is there.
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    assert_eq!((status, v["error"]["code"].as_str()), (409, Some("conflict")));
    // The log and the stats.
    let (_, v) = env.page("GET", "/service/logs?tail=2", None);
    assert_eq!(v["data"]["lines"].as_array().unwrap().len(), 2);
    assert_eq!(v["data"]["truncated"], true);
    let (_, v) = env.page("GET", "/service/logs?tail=200&level=error", None);
    let levels: Vec<&str> = v["data"]["lines"].as_array().unwrap().iter().map(|l| l["level"].as_str().unwrap()).collect();
    assert_eq!(levels, ["warn", "error"]);
    let (status, head, body) = env.cgi_full("GET", "/v1/service/logs/download", "", b"", &[("cookie", "NAS_SID=admin")]);
    assert_eq!(status, 200);
    assert!(head.contains("text/plain") && head.contains("filename=\"icloud-vault-"), "{head}");
    assert!(String::from_utf8_lossy(&body).starts_with("2026-11-24T02:16:12Z "));
    let (_, v) = env.page("GET", "/service/stats", None);
    assert_eq!(v["data"], json!({ "cpuPercent": 8.0, "memoryBytes": 186_000_000u64, "memoryLimitBytes": 8_000_000_000u64 }));
}

const DIGEST_D: &str = "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const DIGEST_E: &str = "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

fn image_of(env: &Env) -> Value {
    let (status, v) = env.page("GET", "/service", None);
    assert_eq!(status, 200, "{v}");
    v["data"]["image"].clone()
}

/// The parameters the install job was started with, from its file.
fn params_of(env: &Env, id: &str) -> Value {
    let file: Value = serde_json::from_slice(&std::fs::read(env.data.join(format!("jobs/{id}.json"))).unwrap()).unwrap();
    file["params"].clone()
}

#[test]
fn an_install_pulls_the_newest_release_it_can_run_by_digest() {
    let env = Env::new();
    // Not asked yet: the version built into the package.
    assert_eq!(
        image_of(&env),
        json!({ "version": "0.1.1", "reference": format!("{REPO}:0.1.1"), "sizeBytes": 0, "source": "package", "reason": "unchecked" })
    );
    env.docker.offer(&format!("{REPO}@{DIGEST_B}"), Image { setup_code: true, ..Image::good("0.1.5").schema(5) });
    // In GitHub's order: newer ones it can't run (outside the range, a newer package needed, a preview), then 0.1.5.
    env.release_services(&[
        ("0.2.0", DIGEST_C, None),
        ("0.1.7-beta.1", DIGEST_E, None),
        ("0.1.6", DIGEST_D, Some("99.0.0")),
        ("0.1.4", DIGEST_A, None),
        ("0.1.5", DIGEST_B, None),
    ]);
    let (status, v) = env.page("POST", "/updates/check", None);
    assert_eq!(status, 200, "{v}");
    assert_eq!(v["data"]["service"]["current"], "0.1.5", "without a container, the version an install pulls");
    assert_eq!(v["data"]["service"]["available"]["version"], "0.2.0");
    // The newest release it can run, by digest, with its size (asked for although it is not the newest).
    assert_eq!(
        image_of(&env),
        json!({ "version": "0.1.5", "reference": format!("{REPO}@{DIGEST_B}"), "sizeBytes": 81_001_000, "source": "github", "reason": null })
    );
    assert_eq!(env.page("GET", "/session", None).1["data"]["manager"]["defaultImage"], "0.1.1", "the built-in version");

    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config(), "image": format!("{REPO}@{DIGEST_B}") })));
    assert_eq!(status, 202, "{v}");
    let id = v["data"]["jobId"].as_str().unwrap().to_string();
    assert_eq!(params_of(&env, &id)["image"], format!("{REPO}@{DIGEST_B}"));
    let job = env.wait_job(&id);
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(job["to"], "0.1.5");
    assert_eq!(job["result"], json!({ "version": "0.1.5" }));
    assert_eq!(log_keys(&job)[0], "Installing Vault for iCloud {version}");
    assert_eq!(job["log"][0]["msg"]["args"]["version"], "0.1.5");
    assert_eq!(env.docker.pulls(), [format!("{REPO}@{DIGEST_B}")]);
    assert_eq!(env.docker.creates()[0]["Image"], format!("{REPO}@{DIGEST_B}"));
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["container"]["version"], "0.1.5");
    assert_eq!(v["data"]["setupCode"], "7KQ2-RM9X-HN3S");
}

#[test]
fn an_install_pulls_the_built_in_version_when_github_cannot_be_asked() {
    // GitHub can't be reached: an answer it gave before is not used.
    let env = Env::new();
    env.release_services(&[("0.1.5", DIGEST_B, None)]);
    env.page("POST", "/updates/check", None);
    assert_eq!(image_of(&env)["version"], "0.1.5");
    env.github.state.lock().unwrap().down = true;
    env.page("POST", "/updates/check", None);
    let image = image_of(&env);
    assert_eq!((&image["version"], &image["reference"]), (&json!("0.1.1"), &json!(format!("{REPO}:0.1.1"))));
    assert_eq!((&image["source"], &image["reason"]), (&json!("package"), &json!("unreachable")));
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config(), "image": format!("{REPO}:0.1.1") })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!((job["status"].as_str(), job["to"].as_str()), (Some("succeeded"), Some("0.1.1")), "{job}");
    assert_eq!(env.docker.pulls(), [format!("{REPO}:0.1.1")]);

    // The rate limit.
    let env = Env::new();
    env.github.state.lock().unwrap().limited = true;
    env.page("POST", "/updates/check", None);
    assert_eq!((image_of(&env)["version"].as_str(), image_of(&env)["reason"].as_str()), (Some("0.1.1"), Some("rate_limited")));

    // GitHub answers, but no release runs with this package.
    let env = Env::new();
    env.release_services(&[("0.2.0", DIGEST_C, None), ("0.1.6", DIGEST_D, Some("99.0.0"))]);
    env.page("POST", "/updates/check", None);
    let image = image_of(&env);
    assert_eq!((image["version"].as_str(), image["reason"].as_str()), (Some("0.1.1"), Some("none_fits")));
    assert_eq!(image["sizeBytes"], 81_001_000, "the built-in version's size");
}

#[test]
fn the_install_pulls_what_the_page_showed() {
    let env = Env::new();
    env.docker.offer(&format!("{REPO}@{DIGEST_B}"), Image::good("0.1.5").schema(5));
    env.release_services(&[("0.1.5", DIGEST_B, None)]);
    env.page("POST", "/updates/check", None);
    // The page still shows the version from before the check: nothing starts, and it learns the new one.
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config(), "image": format!("{REPO}:0.1.1") })));
    assert_eq!((status, v["error"]["code"].as_str()), (409, Some("image_changed")), "{v}");
    assert_eq!(
        v["error"]["msg"],
        json!({ "key": "The version to install is now {version}. Check it, then install again.", "args": { "version": "0.1.5" } })
    );
    assert_eq!(v["error"]["details"]["image"]["reference"], format!("{REPO}@{DIGEST_B}"));
    assert_eq!(env.page("GET", "/jobs", None).1["data"]["jobs"], json!([]));
    assert!(env.docker.pulls().is_empty());

    // What the page showed is fixed in the job: an answer from GitHub that comes in after the request changes nothing.
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config(), "image": format!("{REPO}@{DIGEST_B}") })));
    assert_eq!(status, 202, "{v}");
    let id = v["data"]["jobId"].as_str().unwrap().to_string();
    let newer = json!({ "checkedAt": "2026-12-05T01:00:00Z", "serviceReleases": [
        { "version": "0.1.6", "image": format!("{REPO}@{DIGEST_C}"), "sizeBytes": 1, "requiresPackage": null }] });
    std::fs::write(env.data.join("state/updates.json"), newer.to_string()).unwrap();
    assert_eq!(image_of(&env)["version"], "0.1.6");
    let job = env.wait_job(&id);
    assert_eq!((job["status"].as_str(), job["to"].as_str()), (Some("succeeded"), Some("0.1.5")), "{job}");
    assert_eq!(
        params_of(&env, &id),
        json!({ "config": params_of(&env, &id)["config"], "version": "0.1.5", "image": format!("{REPO}@{DIGEST_B}") })
    );
    assert_eq!(env.docker.pulls(), [format!("{REPO}@{DIGEST_B}")]);

    // Without `image` (the command line), the choice of the moment.
    let env = Env::new();
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    assert_eq!(status, 202, "{v}");
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["to"], "0.1.1");
}

#[test]
fn an_install_never_pulls_a_version_older_than_the_data() {
    let env = Env::new();
    env.docker.offer(&format!("{REPO}@{DIGEST_B}"), Image::good("0.1.5").schema(5));
    env.release_services(&[("0.1.5", DIGEST_B, None)]);
    env.page("POST", "/updates/check", None);
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    assert_eq!(status, 202, "{v}");
    env.wait_job(v["data"]["jobId"].as_str().unwrap());
    let (_, v) = env.page("DELETE", "/service", None);
    env.wait_job(v["data"]["jobId"].as_str().unwrap());
    let kept: Value = serde_json::from_slice(&std::fs::read(env.data.join("state/previous.json")).unwrap()).unwrap();
    assert_eq!((kept["kind"].as_str(), kept["version"].as_str()), (Some("removed"), Some("0.1.5")));

    // Installing again while GitHub can't be reached would pull the built-in 0.1.1 over data of 0.1.5.
    env.github.state.lock().unwrap().down = true;
    env.page("POST", "/updates/check", None);
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    assert_eq!((status, v["error"]["code"].as_str()), (422, Some("validation")), "{v}");
    let m = &v["error"]["fields"]["folders.data"];
    assert_eq!(m["args"], json!({ "version": "0.1.5", "installs": "0.1.1" }));
    assert!(m["key"].as_str().unwrap().contains("the version built into this package, and GitHub can't be asked"), "{m}");
    assert!(env.page("GET", "/jobs?active=1", None).1["data"]["jobs"].as_array().unwrap().is_empty());
    // With GitHub back, 0.1.5 goes on with its data.
    env.github.state.lock().unwrap().down = false;
    env.page("POST", "/updates/check", None);
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    assert_eq!(status, 202, "{v}");
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["to"], "0.1.5");

    // A folder known only by the copies an upgrade left (from 0.1.3, so at least that), and no release fits.
    let env = Env::new();
    let data = env.root.join("share/CACHEDEV1_DATA/Container/old");
    std::fs::create_dir_all(&data).unwrap();
    fake_db(&data.join("icloud-vault.db"), 4);
    fake_db(&data.join("icloud-vault-0.1.3.db"), 4);
    env.release_services(&[("0.2.0", DIGEST_C, None)]);
    env.page("POST", "/updates/check", None);
    let mut cfg = env.config();
    cfg["folders"]["data"] = json!("/share/Container/old");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": cfg })));
    assert_eq!(status, 422, "{v}");
    let m = &v["error"]["fields"]["folders.data"];
    assert_eq!(m["args"], json!({ "version": "0.1.3", "installs": "0.1.1" }));
    assert!(m["key"].as_str().unwrap().contains("the newest version this package can install"), "{m}");
    // Copies without a database: no data to protect.
    std::fs::remove_file(data.join("icloud-vault.db")).unwrap();
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": cfg })));
    assert_eq!(status, 202, "{v}");
    env.wait_job(v["data"]["jobId"].as_str().unwrap());
}

#[test]
fn a_failed_install_keeps_the_version_only_when_it_ran() {
    let env = Env::new();
    // The download fails: the data folder never saw 0.1.5.
    env.release_services(&[("0.1.5", DIGEST_B, None)]);
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["failure"]["reason"], "download_failed");
    let kept = || -> Value { serde_json::from_slice(&std::fs::read(env.data.join("state/previous.json")).unwrap()).unwrap() };
    assert_eq!((kept()["kind"].as_str(), kept()["version"].as_str()), (Some("failed"), None));
    // It starts but never gets healthy: it may have written to the data folder.
    env.docker.offer(&format!("{REPO}@{DIGEST_B}"), Image::good("0.1.5").schema(5).health(Health::Never));
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["failure"]["reason"], "health_timeout");
    assert_eq!(kept()["version"], "0.1.5");
    // A later install that fails before starting keeps what is known of the same folder.
    env.docker.pull_error(Some("manifest unknown"));
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(kept()["version"], "0.1.5");
}

#[test]
fn a_config_that_breaks_the_rules_is_refused() {
    let env = Env::new();
    let mut cfg = env.config();
    cfg["folders"]["cache"] = cfg["folders"]["data"].clone();
    cfg["network"]["nasHttpPort"] = json!(8080);
    cfg["network"]["nasHttpsPort"] = json!(443);
    cfg["user"]["name"] = json!("ghost");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": cfg })));
    assert_eq!(status, 422);
    let f = &v["error"]["fields"];
    assert_eq!(f["folders.cache"]["key"], "The same folder is chosen twice");
    assert_eq!(f["network.nasHttpPort"]["key"], "QTS's own pages use this port. Choose another one.");
    assert_eq!(f["network.nasHttpsPort"]["key"], "The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.");
    assert_eq!(f["user"]["key"], "This NAS user no longer exists");
    assert!(env.docker.creates().is_empty());
}

#[test]
fn a_failed_install_removes_its_container_and_keeps_the_settings() {
    let env = Env::new();
    env.docker.offer(&format!("{REPO}:0.1.1"), Image::good("0.1.1").health(Health::Never));
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "failed");
    assert_eq!(job["failure"]["reason"], "health_timeout");
    assert_eq!(job["failure"]["seconds"], 3);
    assert!(env.docker.containers().is_empty(), "{:?}", env.docker.containers());
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["installed"], false);
    assert_eq!(v["data"]["previousKind"], "failed");
    assert_eq!(v["data"]["previous"]["folders"]["data"], "/share/Container/icloud-vault/data");
    // The folders it made stay.
    assert!(env.data_folder().is_dir());

    // A download that fails, a disk that is full.
    let env = Env::new();
    env.docker.pull_error(Some("write /var/lib/docker/tmp: no space left on device"));
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["failure"]["reason"], "disk_full");
    assert!(log_keys(&job).contains(&"Could not download: {error}".to_string()));
    env.docker.pull_error(Some("Get \"https://ghcr.io/v2/\": dial tcp: lookup ghcr.io: no such host"));
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["failure"]["reason"], "download_failed");
    assert_eq!(step_statuses(&job)[2], ("create".to_string(), "pending".to_string()), "a step that never ran stays pending");
}

#[test]
fn a_port_taken_after_the_check_fails_the_install() {
    let env = Env::new();
    env.docker.take_on_start(8484);
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": env.config() })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "failed");
    assert_eq!(job["failure"]["reason"], "port_in_use", "{job}");
    assert_eq!(job["failure"]["detail"]["key"], "Docker reported an error: {error}");
    assert!(env.docker.containers().is_empty());
}

#[test]
fn settings_are_applied_by_a_new_container_and_put_back_when_it_fails() {
    let env = Env::new();
    env.install();
    let left = format!("{REPO}@{DIGEST_C}");
    env.docker.put_image(&left, Image::good("0.1.0"));
    let token = env.token();
    let mut cfg = env.config();
    assert_eq!(env.page("PUT", "/service/config", Some(json!({ "config": cfg }))).1["error"]["code"], "no_changes");
    cfg["network"]["nasHttpPort"] = json!(8500);
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": cfg })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(job["result"]["changed"], json!(["ports"]));
    assert!(job["result"]["restartedAt"].is_string() && job["result"]["downtimeSeconds"].is_u64());
    assert_eq!(step_statuses(&job).iter().map(|s| s.0.as_str()).collect::<Vec<_>>(), ["stop", "create", "verify", "cleanup"]);
    assert_eq!(job["steps"][0]["label"]["key"], "Stop the current container and keep it aside");
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["config"]["network"]["nasHttpPort"], 8500);
    let body = env.docker.creates().last().unwrap().clone();
    assert_eq!(body["HostConfig"]["PortBindings"]["8484/tcp"], json!([{ "HostPort": "8500" }]), "NAS 8500 to its 8484");
    assert!(env.docker.env_of("icloud-vault").contains(&"ICV_PUBLIC_HTTP_PORT=8500".to_string()));
    assert_eq!(env.token(), token, "the secret stays with the service");
    assert_eq!(env.docker.containers().len(), 1);
    assert_eq!(env.docker.images(), [format!("{REPO}:0.1.1"), left], "applying settings removes no image");

    // A setting the new container cannot run with: the previous settings come back.
    env.docker.behave(&format!("{REPO}:0.1.1"), Image { fails_on_port: Some(8600), ..Image::good("0.1.1") });
    cfg["network"]["nasHttpPort"] = json!(8600);
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": cfg })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "rolled_back", "{job}");
    assert_eq!(job["failure"]["reason"], "exited");
    let last = job["steps"].as_array().unwrap().last().unwrap().clone();
    assert_eq!((last["key"].as_str(), last["status"].as_str()), (Some("rollback"), Some("done")));
    assert_eq!(last["label"]["key"], "Switch back to the previous settings");
    assert_eq!(last["detail"]["key"], "The previous settings are back");
    assert!(log_keys(&job).contains(&"The previous settings passed the health check; switched back".to_string()));
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["config"]["network"]["nasHttpPort"], 8500);
    assert_eq!(v["data"]["container"]["status"], "running");
    assert_eq!(env.docker.containers().len(), 1);
}

#[test]
fn start_stop_restart_and_remove() {
    let env = Env::new();
    assert_eq!(env.page("POST", "/service/stop", None).1["error"]["code"], "conflict", "nothing installed yet");
    env.install();
    for (action, running) in [("stop", false), ("start", true), ("restart", true)] {
        let (status, v) = env.page("POST", &format!("/service/{action}"), None);
        assert_eq!(status, 202, "{v}");
        let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
        assert_eq!(job["status"], "succeeded", "{action}: {job}");
        assert_eq!(job["result"], json!({}));
        assert_eq!(env.docker.containers()[0].2, running, "{action}");
    }
    let (_, v) = env.page("GET", "/jobs", None);
    assert_eq!(v["data"]["jobs"].as_array().unwrap().len(), 4);
    assert_eq!(env.page("GET", "/jobs?active=1", None).1["data"]["jobs"], json!([]));

    let (status, v) = env.page("DELETE", "/service", None);
    assert_eq!(status, 202);
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["result"], json!({ "keptFolders": true }));
    assert!(env.docker.containers().is_empty());
    assert!(env.data_folder().join("icloud-vault.db").exists(), "the folders stay");
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["previousKind"], "removed");
    assert_eq!(v["data"]["previous"]["network"]["nasHttpPort"], 8484);
    // Installing again continues with the same folders.
    env.install();
}

#[test]
fn a_container_that_will_not_start_fails_the_start() {
    let env = Env::new();
    env.install();
    let (_, v) = env.page("POST", "/service/stop", None);
    env.wait_job(v["data"]["jobId"].as_str().unwrap());
    env.docker.behave(&format!("{REPO}:0.1.1"), Image::good("0.1.1").health(Health::Exit(3, Duration::ZERO)));
    let (_, v) = env.page("POST", "/service/start", None);
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "failed");
    assert_eq!((job["failure"]["reason"].as_str(), job["failure"]["exitCode"].as_i64()), (Some("exited"), Some(3)));
    assert!(log_keys(&job).contains(&"The container stopped with exit code {exitCode}".to_string()));
    assert!(log_keys(&job).contains(&"Last output of the container:".to_string()));
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!((v["data"]["container"]["status"].as_str(), v["data"]["container"]["exitCode"].as_i64()), (Some("exited"), Some(3)));
}

// ---------------------------------------------------------------------------------------------------------------
// Upgrades from the page

fn upgrade_to(env: &Env, version: &str, digest: &str, image: Image) -> Value {
    env.docker.offer(&format!("{REPO}@{digest}"), image);
    env.release_service(version, digest, None);
    let (_, v) = env.page("POST", "/updates/check", None);
    assert_eq!(v["data"]["service"]["available"]["version"], version, "{v}");
    let (status, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    assert_eq!(status, 202, "{v}");
    assert_eq!(v["data"]["planId"], Value::Null);
    env.wait_job(v["data"]["jobId"].as_str().unwrap())
}

/// The versions whose images a job removed, sorted.
fn removed_images(job: &Value) -> Vec<String> {
    let mut v: Vec<String> = job["log"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["msg"]["key"] == "Removed the image of Vault for iCloud {version}")
        .filter_map(|e| e["msg"]["args"]["version"].as_str().map(str::to_string))
        .collect();
    v.sort();
    v
}

#[test]
fn an_upgrade_replaces_the_container() {
    let env = Env::new();
    env.install();
    let token = env.token();
    let job = upgrade_to(&env, "0.1.5", DIGEST_A, Image::good("0.1.5").schema(5));
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!((job["from"].as_str(), job["to"].as_str()), (Some("0.1.1"), Some("0.1.5")));
    assert_eq!(job["result"]["version"], "0.1.5");
    assert!(job["result"]["restartedAt"].is_string() && job["result"]["downtimeSeconds"].is_u64());
    assert_eq!(step_statuses(&job).iter().map(|s| s.1.as_str()).collect::<Vec<_>>(), ["done"; 4]);
    let keys = log_keys(&job);
    for k in [
        "Upgrading the service: {from} → {to}",
        "Downloading {image}",
        "Stopped the old container and kept it as {name}",
        "Copied the database to {fileName}",
        "Created the new container with the same settings ({version})",
        "Passed the health check",
        "Removed the old container {name}",
        "Removed the image of Vault for iCloud {version}",
        "Done",
    ] {
        assert!(keys.contains(&k.to_string()), "{k} in {keys:?}");
    }
    let c = env.docker.containers();
    assert_eq!(c.len(), 1, "the old container is gone");
    assert_eq!(c[0].1, format!("{REPO}@{DIGEST_A}"));
    assert_eq!(removed_images(&job), ["0.1.1"]);
    assert_eq!(env.docker.images(), [format!("{REPO}@{DIGEST_A}")], "and so is the old version's image");
    assert_eq!(env.token(), token);
    assert_eq!(schema_of(&env.data_folder().join("icloud-vault-0.1.1.db")), Some(4), "the copy made before");
    assert!(env.docker.pulls().contains(&format!("{REPO}@{DIGEST_A}")));
    let (_, v) = env.page("GET", "/updates", None);
    assert_eq!(v["data"]["service"]["current"], "0.1.5");
    assert_eq!(v["data"]["service"]["available"], Value::Null);
    assert_eq!(env.page("POST", "/upgrades", Some(json!({ "target": "service" }))).1["error"]["code"], "no_update");
}

#[test]
fn an_upgrade_removes_only_the_projects_images_nothing_uses() {
    let env = Env::new();
    env.install();
    // Left by earlier packages, on both registries (Docker lists Docker Hub's without docker.io/), one with two tags
    // and one named in both: Docker removes neither by its id.
    let ghcr = format!("{REPO}@{DIGEST_C}");
    let hub = format!("ctsite/icloud-vault@{DIGEST_B}");
    env.docker.put_image(&ghcr, Image::good("0.1.2"));
    env.docker.name_image(&ghcr, &format!("{REPO}:0.1.2"));
    env.docker.name_image(&ghcr, &format!("{REPO}:latest"));
    env.docker.put_image(&hub, Image::good("0.1.3"));
    env.docker.name_image(&hub, &format!("{REPO}:0.1.3"));
    // One a stopped container of someone else's runs, which keeps its names, and another project's.
    let used = format!("{REPO}@sha256:{}", "d".repeat(64));
    let other = format!("homebridge/homebridge@sha256:{}", "e".repeat(64));
    env.docker.put_image(&used, Image::good("0.1.4"));
    env.docker.name_image(&used, &format!("{REPO}:0.1.4"));
    env.docker.put_image(&other, Image::good("2026-12-03"));
    env.docker.stopped_container("someone-else", &used);

    let job = upgrade_to(&env, "0.1.5", DIGEST_A, Image::good("0.1.5").schema(5));
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(removed_images(&job), ["0.1.1", "0.1.2", "0.1.3"]);
    let mut kept = vec![format!("{REPO}@{DIGEST_A}"), used, format!("{REPO}:0.1.4"), other];
    kept.sort();
    assert_eq!(env.docker.images(), kept);
}

#[test]
fn a_failed_upgrade_switches_back_and_puts_the_database_back() {
    let env = Env::new();
    env.install();
    let job = upgrade_to(&env, "0.1.5", DIGEST_B, Image::good("0.1.5").schema(9).health(Health::Exit(1, Duration::from_millis(200))));
    assert_eq!(job["status"], "rolled_back", "{job}");
    let f = &job["failure"];
    assert_eq!((f["reason"].as_str(), f["exitCode"].as_i64(), f["previous"].as_str()), (Some("exited"), Some(1), Some("0.1.1")));
    let last = job["steps"].as_array().unwrap().last().unwrap().clone();
    assert_eq!((last["key"].as_str(), last["status"].as_str()), (Some("rollback"), Some("done")));
    assert_eq!(last["label"], json!({ "key": "Switch back to {version}", "args": { "version": "0.1.1" } }));
    assert_eq!(last["detail"]["key"], "The previous container is back and passed its health check");
    let keys = log_keys(&job);
    for k in [
        "The new container stopped with exit code {exitCode}",
        "Last output of the new container:",
        "Removed the new container and gave {name} its name back",
        "Put the database copy back",
        "{version} passed its health check; switched back",
    ] {
        assert!(keys.contains(&k.to_string()), "{k} in {keys:?}");
    }
    assert!(job["log"].as_array().unwrap().iter().any(|e| e["raw"].is_string()), "the container's own output");
    // The previous container runs again under its name; the database is the copy, the changed one is kept.
    let c = env.docker.containers();
    assert_eq!(c.len(), 1);
    assert_eq!(
        (c[0].0.as_str(), c[0].1.as_str(), c[0].2, c[0].3.as_str()),
        ("icloud-vault", "ghcr.io/ctsite/icloud-vault:0.1.1", true, "unless-stopped")
    );
    assert_eq!(removed_images(&job), Vec::<String>::new());
    assert_eq!(env.docker.images(), [format!("{REPO}:0.1.1"), format!("{REPO}@{DIGEST_B}")], "a failed upgrade removes no image");
    // The old version wrote its own schema again when it started; the changed file was kept aside.
    assert_eq!(schema_of(&env.data_folder().join("icloud-vault.db.failed-0.1.5")), Some(9));
}

#[test]
fn an_upgrade_that_never_gets_healthy_or_runs_out_of_memory_rolls_back() {
    let env = Env::new();
    env.install();
    let job = upgrade_to(&env, "0.1.5", DIGEST_A, Image::good("0.1.5").health(Health::Never));
    assert_eq!(job["status"], "rolled_back");
    assert_eq!((job["failure"]["reason"].as_str(), job["failure"]["seconds"].as_u64()), (Some("health_timeout"), Some(3)));
    assert!(log_keys(&job).contains(&"Did not pass the health check within {seconds} seconds".to_string()));
    let verify = job["steps"].as_array().unwrap().iter().find(|s| s["key"] == "verify").unwrap().clone();
    assert_eq!(
        (verify["status"].as_str(), verify["detail"]["key"].as_str()),
        (Some("failed"), Some("Did not pass the health check within {seconds} seconds"))
    );
    assert!(!log_keys(&job).contains(&"Put the database copy back".to_string()), "the schema did not change");

    let job = upgrade_to(&env, "0.1.6", DIGEST_C, Image::good("0.1.6").health(Health::Oom(Duration::from_millis(200))));
    assert_eq!(job["status"], "rolled_back");
    assert_eq!(job["failure"]["reason"], "out_of_memory");
    assert_eq!(job["failure"]["freeBytes"], 180_000 * 1024);
    assert_eq!(env.docker.containers()[0].1, "ghcr.io/ctsite/icloud-vault:0.1.1");
}

#[test]
fn an_image_the_registry_does_not_have_fails_the_download() {
    let env = Env::new();
    env.install();
    // The release names a digest the registry does not have (or whose content does not match it).
    env.release_service("0.1.5", DIGEST_A, None);
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "failed");
    assert_eq!(job["failure"]["reason"], "download_failed");
    assert_eq!(env.docker.containers()[0].1, "ghcr.io/ctsite/icloud-vault:0.1.1", "nothing changed");
}

#[test]
fn a_release_that_needs_a_newer_package_waits_for_it() {
    let env = Env::new();
    env.install();
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    env.release_service("0.1.5", DIGEST_A, Some("9.0.0"));
    env.page("POST", "/updates/check", None);
    let (status, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    assert_eq!((status, v["error"]["code"].as_str()), (409, Some("package_too_old")));
    assert_eq!(v["error"]["details"]["requiredPackage"], "9.0.0");
    assert_eq!(v["error"]["msg"], json!({ "key": "Upgrade the package to {version} first", "args": { "version": "9.0.0" } }));
}

#[test]
fn one_job_at_a_time() {
    let env = Env::new();
    env.install();
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5").health(Health::Healthy(Duration::from_millis(1500))));
    env.release_service("0.1.5", DIGEST_A, None);
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    let id = v["data"]["jobId"].as_str().unwrap().to_string();
    let (status, v) = env.page("POST", "/service/stop", None);
    assert_eq!((status, v["error"]["code"].as_str()), (409, Some("busy")));
    assert_eq!(v["error"]["details"]["jobId"], id.as_str());
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["job"]["id"], id.as_str());
    assert!(v["data"]["job"].get("log").is_none());
    assert_eq!(env.page("GET", "/jobs?active=1", None).1["data"]["jobs"][0]["id"], id.as_str());
    env.wait_job(&id);
}

// ---------------------------------------------------------------------------------------------------------------
// Upgrades the service asks for

fn order(env: &Env, token: &str, id: &str, to: &str, digest: &str) -> (u16, Value) {
    env.service(
        token,
        "POST",
        "/upgrades",
        Some(json!({ "id": id, "from": "0.1.1", "to": to, "image": format!("{REPO}@{digest}"), "healthTimeoutSeconds": 120, "stopTimeoutSeconds": 90 })),
    )
}

fn wait_state(env: &Env, token: &str, id: &str, state: &str) -> Value {
    for _ in 0..300 {
        let (_, v) = env.service(token, "GET", &format!("/upgrades/{id}"), None);
        if v["state"] == state {
            return v;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{id} never reached {state}");
}

#[test]
fn the_service_upgrades_through_the_protocol() {
    let env = Env::new();
    env.install();
    let token = env.token();
    assert_eq!(env.service("0".repeat(64).as_str(), "GET", "/info", None).0, 401);
    let (status, v) = env.service(&token, "GET", "/info", None);
    assert_eq!(status, 200);
    assert_eq!(
        v,
        json!({ "protocol": 1, "manager": env!("CARGO_PKG_VERSION"), "supportedImages": ">=0.1.1, <0.2.0", "capabilities": ["ports"] })
    );

    assert_eq!(order(&env, &token, "u1", "0.1.5", DIGEST_A).0, 202);
    // Only the project's images, by digest.
    let (status, v) = env.service(
        &token,
        "POST",
        "/upgrades",
        Some(json!({ "id": "u9", "from": "0.1.1", "to": "0.1.5", "image": format!("ghcr.io/evil/icloud-vault@{DIGEST_A}") })),
    );
    assert_eq!((status, v["code"].as_str()), (422, Some("image_not_allowed")));
    let (status, v) = env.service(
        &token,
        "POST",
        "/upgrades",
        Some(json!({ "id": "u9", "from": "0.1.1", "to": "0.1.5", "image": format!("{REPO}:0.1.5") })),
    );
    assert_eq!((status, v["code"].as_str()), (422, Some("image_not_allowed")));
    // A version this package cannot run.
    let (status, v) = order(&env, &token, "u9", "0.3.0", DIGEST_A);
    assert_eq!((status, v["code"].as_str()), (409, Some("version_unsupported")));
    let _ = env.wait_job("u1");
}

#[test]
fn a_protocol_upgrade_waits_for_proceed() {
    let env = Env::new();
    env.install();
    let token = env.token();
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    let (status, v) = order(&env, &token, "u1764000000000", "0.1.5", DIGEST_A);
    assert_eq!(status, 202, "{v}");
    assert_eq!(v["state"], "preparing");
    // The same order again is the same job; another one is busy.
    assert_eq!(order(&env, &token, "u1764000000000", "0.1.5", DIGEST_A).0, 202);
    assert_eq!(order(&env, &token, "u2", "0.1.5", DIGEST_A).1["code"], "busy");

    let ready = wait_state(&env, &token, "u1764000000000", "ready");
    assert_eq!(ready["download"]["doneBytes"], 2_000_000);
    // The page sees the service's job, and nothing else can start.
    let job = env.wait_status("u1764000000000", "waiting");
    assert_eq!(job["origin"], "service");
    assert_eq!(job["steps"][1]["key"], "prepare");
    assert_eq!(job["steps"][1]["status"], "running");
    assert_eq!(env.page("POST", "/service/stop", None).1["error"]["code"], "busy");
    assert_eq!(env.docker.containers()[0].1, "ghcr.io/ctsite/icloud-vault:0.1.1", "nothing changed before proceed");

    let (status, v) = env.service(&token, "POST", "/upgrades/u1764000000000/proceed", Some(json!({})));
    assert_eq!((status, v["state"].as_str()), (202, Some("running")));
    assert_eq!(env.service(&token, "POST", "/upgrades/u1764000000000/proceed", Some(json!({}))).1["code"], "wrong_state");
    let done = wait_state(&env, &token, "u1764000000000", "succeeded");
    assert!(done["restartedAt"].is_string());
    assert_eq!(done["failure"], Value::Null);
    let log: Vec<&str> = done["log"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
    assert!(log.iter().any(|l| l.ends_with(" Vault for iCloud asked to upgrade to 0.1.5")), "{log:?}");
    assert!(log.iter().any(|l| l.ends_with(" Vault for iCloud is ready; replacing the container")));
    assert!(!log.iter().any(|l| l.contains("Copied the database")), "the service made its own copy");
    let job = env.wait_job("u1764000000000");
    assert_eq!(job["status"], "succeeded");
    assert_eq!(env.docker.containers()[0].1, format!("{REPO}@{DIGEST_A}"));
    // The token of the new container is the same: the new version can read the outcome.
    assert_eq!(env.service(&env.token(), "GET", "/upgrades/u1764000000000", None).1["state"], "succeeded");
    assert_eq!(env.service(&env.token(), "GET", "/upgrades/nope", None).0, 404);
}

#[test]
fn the_service_may_cancel_before_proceed() {
    let env = Env::new();
    env.install();
    let token = env.token();
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    order(&env, &token, "u5", "0.1.5", DIGEST_A);
    wait_state(&env, &token, "u5", "ready");
    let (status, v) = env.service(&token, "DELETE", "/upgrades/u5", None);
    assert_eq!((status, v["state"].as_str()), (200, Some("cancelled")));
    let job = env.wait_job("u5");
    assert_eq!(job["status"], "cancelled");
    assert!(log_keys(&job).contains(&"Vault for iCloud cancelled the upgrade".to_string()));
    assert_eq!(env.docker.containers()[0].1, "ghcr.io/ctsite/icloud-vault:0.1.1");
    // Over: proceeding is the wrong state now, cancelling again is fine.
    assert_eq!(env.service(&token, "POST", "/upgrades/u5/proceed", Some(json!({}))).1["code"], "wrong_state");
    assert_eq!(env.service(&token, "DELETE", "/upgrades/u5", None).0, 200);
}

#[test]
fn a_protocol_rollback_puts_the_services_own_copy_back() {
    let env = Env::new();
    env.install();
    let token = env.token();
    // The service's copy (VACUUM INTO) and its record.
    let data = env.data_folder();
    fake_db(&data.join("icloud-vault-0.1.1.db"), 4);
    std::fs::create_dir_all(data.join("upgrades/u7")).unwrap();
    std::fs::write(
        data.join("upgrades/u7/request.json"),
        json!({ "id": "u7", "backup": { "fileName": "icloud-vault-0.1.1.db", "sizeBytes": 4096, "schemaVersion": 4 } }).to_string(),
    )
    .unwrap();
    env.docker.offer(&format!("{REPO}@{DIGEST_B}"), Image::good("0.1.5").schema(9).health(Health::Never));
    order(&env, &token, "u7", "0.1.5", DIGEST_B);
    wait_state(&env, &token, "u7", "ready");
    env.service(&token, "POST", "/upgrades/u7/proceed", Some(json!({})));
    let v = wait_state(&env, &token, "u7", "rolled_back");
    assert_eq!(v["failure"], json!({ "reason": "health_timeout", "seconds": 3, "freeBytes": null, "exitCode": null }));
    assert!(v["restartedAt"].is_string(), "when the old version passed its health check again");
    let job = env.wait_job("u7");
    assert!(log_keys(&job).contains(&"Put the database copy back".to_string()), "{job}");
    assert_eq!(schema_of(&data.join("icloud-vault.db.failed-0.1.5")), Some(9));
}

// ---------------------------------------------------------------------------------------------------------------
// Updates and this package

#[test]
fn update_checks_keep_what_github_said() {
    let env = Env::new();
    // With a container (without one, the version an install would pull is the current one).
    env.install();
    let (_, v) = env.page("GET", "/updates", None);
    assert_eq!(v["data"]["checkedAt"], Value::Null);
    assert_eq!(v["data"]["package"]["current"], env!("CARGO_PKG_VERSION"));
    {
        let mut s = env.github.state.lock().unwrap();
        s.etag = Some("\"e1\"".into());
    }
    env.release_service("0.1.5", DIGEST_A, Some("0.1.0"));
    let (_, v) = env.page("POST", "/updates/check", None);
    let d = &v["data"];
    assert!(d["checkedAt"].is_string());
    assert_eq!(d["error"], Value::Null);
    let a = &d["service"]["available"];
    assert_eq!((a["version"].as_str(), a["requiresPackage"].as_str()), (Some("0.1.5"), Some("0.1.0")));
    assert_eq!(a["sizeBytes"], 81_001_000, "from the registry's amd64 manifest");
    assert_eq!(a["notesUrl"], "https://github.com/ctsite/icloud-vault/releases/tag/v0.1.5");
    // Asked again: GitHub says nothing changed, the answer stays.
    let before = env.github.requests.load(std::sync::atomic::Ordering::SeqCst);
    let (_, v) = env.page("POST", "/updates/check", None);
    assert_eq!(v["data"]["service"]["available"]["version"], "0.1.5");
    assert!(env.github.requests.load(std::sync::atomic::Ordering::SeqCst) > before);
    // The rate limit: said, and kept until the time GitHub names.
    env.github.state.lock().unwrap().limited = true;
    let (_, v) = env.page("POST", "/updates/check", None);
    assert_eq!(v["data"]["error"]["key"], "GitHub's rate limit was reached; checking again after {retryAt}");
    assert_eq!(v["data"]["error"]["args"]["retryAt"], "2100-01-01T00:00:00Z");
    assert_eq!(v["data"]["service"]["available"]["version"], "0.1.5", "the previous answer is kept");
    let before = env.github.requests.load(std::sync::atomic::Ordering::SeqCst);
    env.page("POST", "/updates/check", None);
    assert_eq!(env.github.requests.load(std::sync::atomic::Ordering::SeqCst), before, "nothing is asked before then");

    let env = Env::new();
    env.github.state.lock().unwrap().down = true;
    let (_, v) = env.page("POST", "/updates/check", None);
    assert_eq!(v["data"]["error"]["key"], "GitHub could not be reached");
}

#[test]
fn the_package_upgrades_itself() {
    let env = Env::new();
    env.install();
    let file = b"QDK package bytes".to_vec();
    env.release_package("9.9.9", &file, &sha256_hex(&file));
    env.installer(0, "installed", Some("9.9.9"));
    let (_, v) = env.page("POST", "/updates/check", None);
    assert_eq!(v["data"]["package"]["available"]["version"], "9.9.9");
    assert!(v["data"]["package"]["available"].get("url").is_none());
    let (status, v) = env.page("POST", "/upgrades", Some(json!({ "target": "package" })));
    assert_eq!(status, 202, "{v}");
    let id = v["data"]["jobId"].as_str().unwrap().to_string();
    // From the moment QTS's installer runs, requests reach the new manager.
    let installed = env.dir.join("installed.txt");
    let job = loop {
        if installed.exists() {
            env.set_var("ICVQ_TEST_VERSION", "9.9.9");
        }
        let (_, v) = env.page("GET", &format!("/jobs/{id}"), None);
        let s = v["data"]["status"].as_str().unwrap_or("").to_string();
        if s != "running" {
            break v["data"].clone();
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(job["result"], json!({ "version": "9.9.9" }));
    assert_eq!(step_statuses(&job).iter().map(|s| s.1.as_str()).collect::<Vec<_>>(), ["done"; 4]);
    assert_eq!(job["steps"][1]["detail"]["args"]["sha256"], sha256_hex(&file).as_str());
    let keys = log_keys(&job);
    for k in [
        "Upgrading this package: {from} → {to}",
        "Downloading {fileName}",
        "SHA-256 matches the published checksum",
        "Handing the package to QTS",
        "QTS installed version {version}",
    ] {
        assert!(keys.contains(&k.to_string()), "{k} in {keys:?}");
    }
    let given = std::fs::read_to_string(&installed).unwrap();
    assert!(given.trim().ends_with("icloud-vault-qnap_9.9.9_x86_64.qpkg"), "{given}");
    assert_eq!(env.page("GET", "/session", None).1["data"]["manager"]["version"], "9.9.9");
    assert_eq!(env.docker.containers()[0].1, "ghcr.io/ctsite/icloud-vault:0.1.1", "the container is never touched");
}

#[test]
fn a_package_whose_checksum_or_signature_is_wrong_is_not_installed() {
    let env = Env::new();
    let file = b"QDK package bytes".to_vec();
    env.release_package("9.9.9", &file, &"0".repeat(64));
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "package" })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "failed");
    assert_eq!(job["failure"]["reason"], "checksum_mismatch");
    assert!(log_keys(&job).contains(&"SHA-256 does not match: expected {expected}, got {actual}".to_string()));
    assert!(!env.dir.join("installed.txt").exists(), "never handed to QTS");

    env.release_package("9.9.9", &file, &sha256_hex(&file));
    env.installer(1, "The package has no valid digital signature", None);
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "package" })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["failure"]["reason"], "signature_refused");
    assert_eq!(job["failure"]["detail"]["args"]["error"], "The package has no valid digital signature");

    env.installer(2, "not enough space on the system volume", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "package" })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["failure"]["reason"], "install_failed");
}

#[test]
fn upgrade_everything_continues_with_the_new_package() {
    let env = Env::new();
    env.install();
    let file = b"QDK package bytes".to_vec();
    env.release_package("9.9.9", &file, &sha256_hex(&file));
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    env.release_service("0.1.5", DIGEST_A, Some("9.9.9"));
    env.installer(0, "installed", Some("9.9.9"));
    env.page("POST", "/updates/check", None);
    let (status, v) = env.page("POST", "/upgrades", Some(json!({ "target": "all" })));
    assert_eq!(status, 202, "{v}");
    let plan = v["data"]["planId"].as_str().unwrap().to_string();
    let first = v["data"]["jobId"].as_str().unwrap().to_string();
    let installed = env.dir.join("installed.txt");
    // Step 1, then step 2, which the new package starts by itself.
    let second = loop {
        if installed.exists() {
            env.set_var("ICVQ_TEST_VERSION", "9.9.9");
        }
        let (_, v) = env.page("GET", "/jobs", None);
        let jobs = v["data"]["jobs"].as_array().unwrap().clone();
        if let Some(j) = jobs.iter().find(|j| j["plan"]["id"] == plan.as_str() && j["plan"]["step"] == 2) {
            break j["id"].as_str().unwrap().to_string();
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let one = env.wait_job(&first);
    assert_eq!(one["status"], "succeeded", "{one}");
    assert_eq!(one["plan"], json!({ "id": plan, "step": 1, "of": 2, "next": null }));
    assert!(log_keys(&one).contains(&"Next: upgrading the service to {version} once the package is installed".to_string()));
    let two = env.wait_job(&second);
    assert_eq!(two["status"], "succeeded", "{two}");
    assert_eq!(two["plan"], json!({ "id": plan, "step": 2, "of": 2, "next": null }));
    assert_eq!(log_keys(&two)[0], "Starting step 2: upgrading the service to {version}");
    assert_eq!(env.docker.containers()[0].1, format!("{REPO}@{DIGEST_A}"));
}

// ---------------------------------------------------------------------------------------------------------------
// What a crash leaves

#[test]
fn a_job_whose_worker_died_reads_as_failed() {
    let env = Env::new();
    std::fs::create_dir_all(env.data.join("jobs")).unwrap();
    let job = json!({
        "id": "j1", "kind": "restart", "status": "running", "origin": "page", "from": null, "to": null, "plan": null,
        "steps": [{ "key": "restart", "label": { "key": "Restart the container" }, "status": "running", "detail": null, "progress": null }],
        "failure": null, "result": null, "startedAt": "2026-11-24T02:23:12Z", "finishedAt": null,
    });
    std::fs::write(env.data.join("jobs/j1.json"), job.to_string()).unwrap();
    let (_, v) = env.page("GET", "/jobs/j1", None);
    assert_eq!(v["data"]["status"], "failed");
    assert_eq!(v["data"]["failure"]["reason"], "unknown");
    assert_eq!(v["data"]["steps"][0]["status"], "failed");
    assert_eq!(env.page("GET", "/jobs/..%2Fetc", None).0, 404);
}

#[test]
fn a_container_left_aside_by_a_crash_is_put_back() {
    let env = Env::new();
    env.install();
    env.docker.rename("icloud-vault", "icloud-vault-previous");
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["installed"], true, "{v}");
    assert_eq!(env.docker.containers()[0].0, "icloud-vault");
}

#[test]
fn a_reinstalled_package_takes_the_container_over() {
    let env = Env::new();
    env.install();
    let token = env.token();
    // The package was removed (with its data folder) and installed again.
    std::fs::remove_dir_all(&env.data).unwrap();
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["installed"], true);
    assert_eq!(v["data"]["config"]["network"]["httpPort"], 8484);
    assert_eq!(env.service(&token, "GET", "/info", None).0, 200, "the service's secret is read from its container");
}
