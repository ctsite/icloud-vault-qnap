//! The tests' own container and registry (debug builds only): with `ICVQ_CONTAINER_NAME` and `ICVQ_IMAGE_REPOSITORY`
//! the manager makes, changes and removes only that container, its `-previous`, and images of that loopback
//! registry, on a daemon that also has the package's own container and the project's images; with
//! `ICVQ_PUBLISH_ADDRESS` every container it makes publishes its ports on that loopback address only.

mod common;

use common::*;
use serde_json::{Value, json};
use std::time::Duration;

const NAME: &str = "vault-under-test";
const PREVIOUS: &str = "vault-under-test-previous";
const REG: &str = "127.0.0.1:5000/acme/vault";
const LOOPBACK: &str = "127.0.0.1";

fn isolated_env() -> Env {
    let env = Env::new();
    env.set_var("ICVQ_CONTAINER_NAME", NAME);
    env.set_var("ICVQ_IMAGE_REPOSITORY", REG);
    env.set_var("ICVQ_PUBLISH_ADDRESS", LOOPBACK);
    // The version built into the package, from the tests' registry.
    env.docker.offer(&format!("{REG}:0.1.1"), Image { setup_code: true, ..Image::good("0.1.1").schema(4) });
    env
}

/// GitHub offers these releases, their images in the tests' registry.
fn releases(env: &Env, list: &[(&str, &str)]) {
    let list: Vec<Value> = list
        .iter()
        .map(|(version, digest)| {
            json!({
                "tag_name": format!("v{version}"), "draft": false, "prerelease": false, "published_at": "2026-11-20T08:00:00Z",
                "html_url": format!("https://github.com/ctsite/icloud-vault/releases/tag/v{version}"),
                "body": format!("New things.\n\nImage: `{REG}@{digest}`\n"),
            })
        })
        .collect();
    env.github.state.lock().unwrap().service = Value::Array(list);
}

fn token(env: &Env) -> String {
    env.docker.env_of(NAME).iter().find_map(|e| e.strip_prefix("ICV_QPKG_TOKEN=").map(str::to_string)).unwrap()
}

fn page_upgrade(env: &Env, version: &str) -> Value {
    let (_, v) = env.page("POST", "/updates/check", None);
    assert_eq!(v["data"]["service"]["available"]["version"], version, "{v}");
    let (status, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    assert_eq!(status, 202, "{v}");
    env.wait_job(v["data"]["jobId"].as_str().unwrap())
}

fn service_state(env: &Env, token: &str, id: &str, state: &str) -> Value {
    for _ in 0..300 {
        let (_, v) = env.service(token, "GET", &format!("/upgrades/{id}"), None);
        if v["state"] == state {
            return v;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{id} never reached {state}");
}

/// The addresses a container's ports are published on, one per mapping ("" for every address of the NAS).
fn publish_addresses(body: &Value) -> Vec<String> {
    let Some(m) = body["HostConfig"]["PortBindings"].as_object() else { return Vec::new() };
    m.values()
        .flat_map(|v| v.as_array().cloned().unwrap_or_default())
        .map(|b| b["HostIp"].as_str().unwrap_or_default().to_string())
        .collect()
}

/// Why a request that changes something on the daemon is not one the tests' switches allow, or `None` when it is.
fn foreign(c: &Call) -> Option<String> {
    let ours = |n: &str| n == NAME || n == PREVIOUS;
    let our_image = |n: &str| n.strip_prefix(REG).is_some_and(|rest| rest.starts_with('@') || rest.starts_with(':'));
    let query = |k: &str| {
        c.query.split('&').filter_map(|p| p.split_once('=')).find(|(key, _)| *key == k).map(|(_, v)| decode(v)).unwrap_or_default()
    };
    if c.path.contains("prune") {
        return Some("a prune".into());
    }
    if c.method == "GET" {
        return None;
    }
    let p: Vec<&str> = c.path.trim_matches('/').split('/').collect();
    let ok = match (c.method.as_str(), p.as_slice()) {
        ("POST", ["containers", "create"]) => ours(&query("name")) && our_image(c.body["Image"].as_str().unwrap_or("")),
        ("POST", ["containers", _, "rename"]) => c.container.as_deref().is_some_and(ours) && ours(&query("name")),
        ("POST", ["containers", _, "start" | "stop" | "restart" | "update"]) | ("DELETE", ["containers", _]) => {
            c.container.as_deref().is_some_and(ours)
        }
        ("POST", ["images", "create"]) => query("fromImage") == REG,
        ("DELETE", ["images", name]) => our_image(&decode(name)),
        _ => false,
    };
    (!ok).then(|| format!("{} {}?{} on {:?}: {}", c.method, c.path, c.query, c.container, c.body))
}

#[test]
fn the_tests_switches_keep_the_manager_to_its_own_container_and_registry() {
    let env = isolated_env();
    // On the same daemon: the package's own container (stopped, as made by the package) and the project's images,
    // one of them unused, which an upgrade without the switch would remove.
    let installed = format!("{REPO}@{DIGEST_C}");
    let unused = format!("{REPO}@{DIGEST_B}");
    env.docker.put_image(&installed, Image::good("0.2.0"));
    env.docker.put_image(&unused, Image::good("0.1.4"));
    env.docker.name_image(&unused, &format!("{REPO}:0.1.4"));
    env.docker.stopped_container("icloud-vault", &installed);
    env.docker.set_label("icloud-vault", "icloud-vault-qnap.managed", "1");
    let before = env.docker.images();

    // The package's container is not this manager's: nothing is installed yet.
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["installed"], false, "{v}");

    // Install (the built-in version: GitHub offers nothing yet), from the tests' registry.
    let job = env.install();
    assert_eq!(job["to"], "0.1.1", "{job}");
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["container"]["name"], NAME, "{v}");
    assert!(env.docker.pulls().contains(&format!("{REG}:0.1.1")));

    // An upgrade from the page: the earlier image of the tests' registry goes, the project's stay.
    env.docker.offer(&format!("{REG}@{DIGEST_A}"), Image::good("0.1.5").schema(5));
    releases(&env, &[("0.1.5", DIGEST_A)]);
    let job = page_upgrade(&env, "0.1.5");
    assert_eq!(job["status"], "succeeded", "{job}");
    let mut images = before.clone();
    images.push(format!("{REG}@{DIGEST_A}"));
    images.sort();
    assert_eq!(env.docker.images(), images, "only the tests' 0.1.1 went");

    // One that never passes its health check: switched back, under the test's name.
    env.docker.offer(&format!("{REG}@{DIGEST_B}"), Image::good("0.1.6").schema(6).health(Health::Never));
    releases(&env, &[("0.1.6", DIGEST_B), ("0.1.5", DIGEST_A)]);
    let job = page_upgrade(&env, "0.1.6");
    assert_eq!(job["status"], "rolled_back", "{job}");

    // The service's own upgrade: only images of the tests' registry, and a version in range.
    let token = token(&env);
    let order = |id: &str, to: &str, image: &str| {
        env.service(
            &token,
            "POST",
            "/upgrades",
            Some(json!({ "id": id, "from": "0.1.5", "to": to, "image": image, "healthTimeoutSeconds": 120, "stopTimeoutSeconds": 90 })),
        )
    };
    let (status, v) = order("u1", "0.1.7", &format!("{REPO}@{DIGEST_A}"));
    assert_eq!((status, v["code"].as_str()), (422, Some("image_not_allowed")), "the project's images are not the tests'");
    let (status, v) = order("u2", "0.3.0", &format!("{REG}@{DIGEST_C}"));
    assert_eq!((status, v["code"].as_str()), (409, Some("version_unsupported")));
    env.docker.offer(&format!("{REG}@{DIGEST_C}"), Image::good("0.1.7").schema(7));
    let (status, v) = order("u3", "0.1.7", &format!("{REG}@{DIGEST_C}"));
    assert_eq!(status, 202, "{v}");
    service_state(&env, &token, "u3", "ready");
    env.service(&token, "POST", "/upgrades/u3/proceed", Some(json!({})));
    service_state(&env, &token, "u3", "succeeded");
    env.wait_job("u3");

    // Settings from the page, then ports from the website: new containers, the ports still on the loopback address.
    let mut cfg = env.config();
    cfg["network"]["nasHttpPort"] = json!(8500);
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": cfg })));
    assert_eq!(status, 202, "{v}");
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");
    let token = self::token(&env);
    let (status, v) = env.service(
        &token,
        "POST",
        "/network/ports",
        Some(json!({ "id": "p1", "httpPort": 8501, "httpsPort": 8485, "healthTimeoutSeconds": 120, "stopTimeoutSeconds": 90 })),
    );
    assert_eq!((status, v["state"].as_str()), (202, Some("ready")), "{v}");
    env.service(&token, "POST", "/network/ports/p1/proceed", Some(json!({})));
    assert_eq!(env.wait_job("p1")["status"], "succeeded");
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(
        (v["data"]["config"]["network"]["nasHttpPort"].as_u64(), v["data"]["config"]["network"]["httpPort"].as_u64()),
        (Some(8500), Some(8501)),
        "{v}"
    );

    // Stop, start, restart and remove.
    for action in ["stop", "start", "restart"] {
        let (status, v) = env.page("POST", &format!("/service/{action}"), None);
        assert_eq!(status, 202, "{v}");
        assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");
    }
    let (status, v) = env.page("DELETE", "/service", None);
    assert_eq!(status, 202, "{v}");
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");

    // The package's container and the project's images are as they were.
    let c = env.docker.containers();
    assert_eq!(c, [("icloud-vault".to_string(), installed.clone(), false, "no".to_string())]);
    let images = env.docker.images();
    for i in &before {
        assert!(images.contains(i), "{i} is still there: {images:?}");
    }
    assert!(!env.docker.pulls().iter().any(|p| p.starts_with(REPO)), "nothing came from the project's registry");

    // Every request that changed something named the test's container or the tests' registry.
    let calls = env.docker.calls();
    let changes = calls.iter().filter(|c| c.method != "GET").count();
    assert!(changes > 20, "the flows above changed things: {changes}");
    for k in ["containers/create", "/rename", "/stop", "/start", "/update", "images/create"] {
        assert!(calls.iter().any(|c| c.method == "POST" && c.path.contains(k)), "{k} was sent");
    }
    assert!(calls.iter().any(|c| c.method == "DELETE" && c.path.starts_with("/images/")), "an image was removed");
    assert!(calls.iter().any(|c| c.method == "DELETE" && c.path.starts_with("/containers/")), "a container was removed");
    let wrong: Vec<String> = calls.iter().filter_map(foreign).collect();
    assert!(wrong.is_empty(), "requests outside the tests' names: {wrong:#?}");

    // Every container made (install, upgrade, the one switched back from, the service's upgrade, settings, ports)
    // published every port on the loopback address only.
    let creates = env.docker.creates();
    assert!(creates.len() >= 6, "{} containers made", creates.len());
    for body in &creates {
        let addresses = publish_addresses(body);
        assert_eq!(addresses.len(), 2, "{body}");
        assert!(addresses.iter().all(|a| a == LOOPBACK), "{addresses:?} in {}", body["HostConfig"]["PortBindings"]);
    }
}

#[test]
fn without_the_switches_the_name_and_registry_are_the_packages() {
    let env = Env::new();
    env.install();
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["container"]["name"], "icloud-vault");
    assert_eq!(env.docker.pulls(), [format!("{REPO}:0.1.1")]);
    let creates = env.docker.creates();
    assert_eq!(creates.len(), 1);
    assert_eq!(publish_addresses(&creates[0]), ["", ""], "every address of the NAS");
}

#[test]
fn a_publish_address_that_is_not_loopback_is_no_switch() {
    let env = Env::new();
    env.set_var("ICVQ_PUBLISH_ADDRESS", "0.0.0.0");
    env.install();
    assert_eq!(publish_addresses(&env.docker.creates()[0]), ["", ""], "as without it");
}
