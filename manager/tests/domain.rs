//! The manager end to end with the domain name: saved at once without a job or a new container, taken as the
//! container's host name the next time one is made, kept for the next install, and the DNS check against the
//! website's addresses (with the tests' resolver).

mod common;

use common::*;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn service(env: &Env) -> Value {
    let (status, v) = env.page("GET", "/service", None);
    assert_eq!(status, 200, "{v}");
    v["data"].clone()
}

fn domain_of(env: &Env) -> String {
    service(env)["config"]["network"]["domain"].as_str().unwrap().to_string()
}

fn hostname_of(env: &Env) -> String {
    service(env)["container"]["hostname"].as_str().unwrap().to_string()
}

fn save(env: &Env, domain: &str) -> (u16, Value) {
    env.page("PUT", "/service/domain", Some(json!({ "domain": domain })))
}

fn label_domain(create: &Value) -> String {
    let label: Value = serde_json::from_str(create["Labels"]["icloud-vault-qnap.config"].as_str().unwrap()).unwrap();
    label["network"]["domain"].as_str().unwrap().to_string()
}

#[test]
fn the_name_is_saved_at_once_and_taken_when_the_container_is_made_again() {
    let env = Env::new();
    let (status, v) = save(&env, "photos.example.com");
    assert_eq!((status, v["error"]["code"].as_str()), (409, Some("conflict")), "not before the install");
    env.install();
    assert_eq!((domain_of(&env), hostname_of(&env)), ("".to_string(), "icloud-vault".to_string()));
    let made = env.docker.creates().len();
    let containers = env.docker.containers();

    let (status, v) = save(&env, " Photos.Example.com. ");
    assert_eq!(status, 200, "{v}");
    assert_eq!(v["data"], json!({ "domain": "photos.example.com" }));
    assert_eq!(domain_of(&env), "photos.example.com");
    assert_eq!(env.docker.creates().len(), made, "no container is made for it");
    assert_eq!(env.docker.containers(), containers, "the container is not touched");
    assert_eq!(env.page("GET", "/jobs?active=1", None).1["data"]["jobs"], json!([]), "no job");
    assert_eq!(hostname_of(&env), "icloud-vault", "the host name waits for the next container");

    for (bad, key) in [
        ("photos", "Enter the whole name, with at least one dot, for example photos.example.com."),
        ("photos_1.example.com", "The name can only use letters, digits, hyphens and dots, for example photos.example.com."),
        ("192.168.1.50", "This is an address, not a name. Enter a name, for example photos.example.com."),
    ] {
        let (status, v) = save(&env, bad);
        assert_eq!((status, v["error"]["fields"]["domain"]["key"].as_str()), (422, Some(key)), "{bad}");
    }
    let (status, _) = env.page("PUT", "/service/domain", Some(json!({ "domain": 3 })));
    assert_eq!(status, 400);
    assert_eq!(domain_of(&env), "photos.example.com", "a refused name changes nothing");

    // Applying never changes the name, and a new name alone is nothing to apply.
    let mut config = service(&env)["config"].clone();
    config["network"]["domain"] = json!("other.example.com");
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": config })));
    assert_eq!((status, v["error"]["code"].as_str()), (409, Some("no_changes")), "{v}");

    // The next container made takes it as its host name (and its label keeps it).
    config["network"]["nasHttpPort"] = json!(9100);
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": config })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!((job["status"].as_str(), &job["result"]["changed"]), (Some("succeeded"), &json!(["ports"])), "{job}");
    let create = env.docker.creates().last().unwrap().clone();
    assert_eq!(create["Hostname"], "photos.example.com");
    assert_eq!(label_domain(&create), "photos.example.com", "the name in effect, not the one the apply sent");
    assert_eq!((domain_of(&env), hostname_of(&env)), ("photos.example.com".to_string(), "photos.example.com".to_string()));

    // Cleared: none, though the container was made with one; an upgrade takes that.
    let (status, v) = save(&env, "");
    assert_eq!((status, &v["data"]), (200, &json!({ "domain": "" })));
    assert_eq!((domain_of(&env), hostname_of(&env)), (String::new(), "photos.example.com".to_string()));
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    env.release_service("0.1.5", DIGEST_A, None);
    env.page("POST", "/updates/check", None);
    let (status, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "succeeded", "{job}");
    let create = env.docker.creates().last().unwrap().clone();
    assert_eq!((create["Hostname"].as_str(), label_domain(&create)), (Some("icloud-vault"), String::new()));
    assert_eq!(hostname_of(&env), "icloud-vault");
}

#[test]
fn the_install_takes_the_name_and_the_next_install_offers_it_again() {
    let env = Env::new();
    let mut config = env.config();
    config["network"]["domain"] = json!("Album.Example.com");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": config.clone() })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(env.docker.creates().last().unwrap()["Hostname"], "album.example.com");
    assert_eq!((domain_of(&env), hostname_of(&env)), ("album.example.com".to_string(), "album.example.com".to_string()));

    // A name saved since is the one the next install offers.
    assert_eq!(save(&env, "photos.example.com").0, 200);
    let (_, v) = env.page("DELETE", "/service", None);
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");
    let s = service(&env);
    assert_eq!((s["previousKind"].as_str(), &s["previous"]["network"]["domain"]), (Some("removed"), &json!("photos.example.com")));
    assert_eq!(s["defaults"]["network"]["domain"], "", "the defaults have none");

    // Installed again without one: none, and the container has the plain host name.
    config["network"]["domain"] = json!("");
    let (_, v) = env.page("POST", "/service", Some(json!({ "config": config.clone() })));
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");
    assert_eq!((domain_of(&env), hostname_of(&env)), (String::new(), "icloud-vault".to_string()));

    // A name that is not one stops the install before anything is done.
    let (_, v) = env.page("DELETE", "/service", None);
    env.wait_job(v["data"]["jobId"].as_str().unwrap());
    config["network"]["domain"] = json!("photos");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": config })));
    assert_eq!(status, 422, "{v}");
    assert_eq!(
        v["error"]["fields"]["network.domain"]["key"],
        "Enter the whole name, with at least one dot, for example photos.example.com."
    );
}

#[test]
fn a_package_without_its_data_folder_reads_the_name_from_the_container() {
    let env = Env::new();
    env.install();
    assert_eq!(save(&env, "photos.example.com").0, 200);
    let mut config = service(&env)["config"].clone();
    config["network"]["nasHttpPort"] = json!(9100);
    let (_, v) = env.page("PUT", "/service/config", Some(json!({ "config": config })));
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");
    // The package is installed again: its data folder is new.
    std::fs::remove_file(env.data.join("state/domain.json")).unwrap();
    assert_eq!(domain_of(&env), "photos.example.com", "the container's label has it");
}

fn check(env: &Env, body: Value) -> Value {
    let (status, v) = env.page("POST", "/check/domain", Some(body));
    assert_eq!(status, 200, "{v}");
    v["data"].clone()
}

#[test]
fn the_dns_check_compares_the_name_with_the_websites_address() {
    let env = Env::new();
    env.dns(json!({
        "photos.example.com": ["192.168.1.20"],
        "nas.example.com": ["10.0.0.2"],
        "album.example.com": ["192.168.1.8"],
        "vault.example.com": ["192.168.1.50"],
        "slow.example.com": "slow",
    }));
    let state = |v: &Value| v["state"].as_str().unwrap_or("").to_string();

    // The NAS's address: any of the NAS's own addresses is right; the one the page was opened with comes first.
    let v = check(&env, json!({ "domain": "Photos.Example.com", "mode": "nas" }));
    assert_eq!(
        v,
        json!({ "valid": true, "state": "here", "resolves": ["192.168.1.20"], "expected": ["192.168.1.20", "10.0.0.2"], "msg": null })
    );
    assert_eq!(state(&check(&env, json!({ "domain": "nas.example.com", "mode": "nas" }))), "here", "another address of the NAS");
    let v = check(&env, json!({ "domain": "album.example.com", "mode": "nas", "host": "10.0.0.2" }));
    assert_eq!(
        (state(&v), &v["resolves"], &v["expected"]),
        ("elsewhere".into(), &json!(["192.168.1.8"]), &json!(["10.0.0.2", "192.168.1.20"]))
    );
    let v = check(&env, json!({ "domain": "missing.example.com", "mode": "nas", "host": "nas.local" }));
    assert_eq!((state(&v), &v["expected"][0]), ("missing".into(), &json!("192.168.1.20")));

    // A fixed address of its own: that address.
    let fixed = |d: &str| state(&check(&env, json!({ "domain": d, "mode": "own", "ip": "192.168.1.50" })));
    assert_eq!((fixed("vault.example.com"), fixed("photos.example.com")), ("here".into(), "elsewhere".into()));
    // From the router, before the install: no address to compare with.
    let dhcp = |d: &str| check(&env, json!({ "domain": d, "mode": "own", "ip": "" }));
    let v = dhcp("album.example.com");
    assert_eq!((state(&v), &v["resolves"], &v["expected"]), ("found".into(), &json!(["192.168.1.8"]), &json!([])));
    assert_eq!(state(&dhcp("missing.example.com")), "missing");

    // A resolver that does not answer: the check does not wait for it.
    let began = Instant::now();
    let v = check(&env, json!({ "domain": "slow.example.com", "mode": "nas" }));
    assert_eq!((state(&v), &v["resolves"]), ("unchecked".into(), &json!([])));
    assert!(began.elapsed() < Duration::from_secs(10), "{:?}", began.elapsed());

    // Not a name.
    let v = check(&env, json!({ "domain": "192.168.1.50", "mode": "nas" }));
    assert_eq!((v["valid"].as_bool(), v["state"].clone()), (Some(false), Value::Null));
    assert_eq!(v["msg"]["key"], "This is an address, not a name. Enter a name, for example photos.example.com.");
    assert_eq!(check(&env, json!({ "domain": "" }))["valid"], false);
    let (status, v) = env.page("POST", "/check/domain", Some(json!({ "domain": "vault.example.com", "mode": "own", "ip": "x" })));
    assert_eq!(
        (status, v["error"]["fields"]["ip"]["key"].as_str()),
        (422, Some("An address looks like 192.168.1.50: four numbers from 0 to 255."))
    );

    // Without a network, the installed container's: here, the router's address it has now.
    assert_eq!(state(&check(&env, json!({ "domain": "photos.example.com" }))), "here", "the NAS's address before the install");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.own_config("") })));
    assert_eq!(status, 202, "{v}");
    assert_eq!(env.wait_job(v["data"]["jobId"].as_str().unwrap())["status"], "succeeded");
    let given = env.docker.address_of("icloud-vault");
    env.dns(json!({ "vault.example.com": [given], "photos.example.com": ["192.168.1.20"] }));
    let v = check(&env, json!({ "domain": "vault.example.com" }));
    assert_eq!((state(&v), &v["expected"]), ("here".into(), &json!([given])));
    assert_eq!(state(&check(&env, json!({ "domain": "photos.example.com" }))), "elsewhere");
}
