//! The manager end to end with the networks: an address of its own (fixed or from the router), the address and
//! folder checks, the certificate and other folders, and the ports the website asks for through the protocol.

mod common;

use common::*;
use serde_json::{Value, json};
use std::time::Duration;

fn install_with(env: &Env, config: Value) -> Value {
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": config })));
    assert_eq!(status, 202, "{v}");
    env.wait_job(v["data"]["jobId"].as_str().unwrap())
}

fn keys_of(job: &Value) -> Vec<String> {
    job["steps"].as_array().unwrap().iter().map(|s| s["key"].as_str().unwrap().to_string()).collect()
}

#[test]
fn networks_and_addresses_are_checked() {
    let env = Env::new();
    let (_, v) = env.page("GET", "/networks", None);
    assert_eq!(
        v["data"]["networks"],
        json!([{ "iface": "bond0", "name": "Adapter 1+2", "switchName": "Virtual Switch 1", "subnet": "192.168.1.0/24",
                 "gateway": "192.168.1.1", "nasAddress": "192.168.1.20", "first": "192.168.1.1", "last": "192.168.1.254", "default": true }])
    );
    env.docker.other_address("homebridge", "192.168.1.30", "02:42:00:00:00:30");
    env.lan_device("192.168.1.40", "A4:83:E7:12:9C:01");
    let check = |ip: &str| env.page("POST", "/check/ip", Some(json!({ "iface": "bond0", "ip": ip }))).1["data"].clone();
    let free = check("192.168.1.50");
    assert_eq!((free["valid"].as_bool(), free["available"].as_bool(), free["reason"].clone()), (Some(true), Some(true), Value::Null));
    assert_eq!(free["msg"]["key"], "No device is using this address right now");
    let c = check("192.168.1.30");
    assert_eq!((c["available"].as_bool(), c["reason"].as_str(), c["name"].as_str()), (Some(false), Some("container"), Some("homebridge")));
    let l = check("192.168.1.40");
    assert_eq!((l["reason"].as_str(), l["mac"].as_str()), (Some("lan"), Some("a4:83:e7:12:9c:01")));
    assert_eq!(l["msg"]["key"], "A device is using this address right now (MAC address {mac}). Choose another one.");
    for (ip, key) in [
        ("192.168.1.20", "This is the NAS's own address. To share it, choose “Use the NAS's address” instead."),
        ("192.168.1.1", "This is the router's address. Choose another one."),
        ("10.0.0.9", "This address is not on {network}'s network. Use one from {first} to {last}."),
        ("192.168.1", "An address looks like 192.168.1.50: four numbers from 0 to 255."),
    ] {
        let v = check(ip);
        assert_eq!((v["valid"].as_bool(), v["msg"]["key"].as_str()), (Some(false), Some(key)), "{ip}");
    }
    env.arp_broken(true);
    let u = check("192.168.1.51");
    assert_eq!((u["available"].as_bool(), u["reason"].as_str()), (Some(true), Some("unchecked")));
    assert_eq!(check_iface(&env, "eth9")["msg"]["key"], "Choose a network");

    // The NAS side a mapping starts from.
    let (_, v) = env.page("GET", "/network/mapping?httpPort=80&httpsPort=443", None);
    assert_eq!(v["data"], json!({ "nasHttpPort": 8484, "nasHttpsPort": 8485 }));
    let (_, v) = env.page("GET", "/network/mapping?httpPort=9000&httpsPort=9443", None);
    assert_eq!(v["data"], json!({ "nasHttpPort": 8484, "nasHttpsPort": 8485 }), "a program listens on 9000");
    let (_, v) = env.page("GET", "/network/mapping?httpPort=9100&httpsPort=9443", None);
    assert_eq!(v["data"], json!({ "nasHttpPort": 9100, "nasHttpsPort": 9443 }));
}

fn check_iface(env: &Env, iface: &str) -> Value {
    env.page("POST", "/check/ip", Some(json!({ "iface": iface, "ip": "192.168.1.50" }))).1["data"].clone()
}

#[test]
fn a_fixed_address_of_its_own() {
    let env = Env::new();
    // A device answers there: refused before anything is made.
    env.lan_device("192.168.1.40", "a4:83:e7:12:9c:01");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": env.own_config("192.168.1.40") })));
    assert_eq!((status, v["error"]["fields"]["network.ip"]["args"]["mac"].as_str()), (422, Some("a4:83:e7:12:9c:01")));

    let job = install_with(&env, env.own_config("192.168.1.50"));
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(keys_of(&job), ["folders", "download", "create", "verify"]);
    assert!(log_keys(&job).contains(&"Created the network {name} ({network})".to_string()));
    let net = env.docker.networks().into_iter().find(|n| n["Name"] == "qnet-static-bond0-icv").expect("the network");
    assert_eq!((net["Options"]["iface"].as_str(), net["IPAM"]["Options"]["iface"].as_str()), (Some("bond0"), Some("bond0")));
    assert_eq!(net["IPAM"]["Config"], json!([{ "Subnet": "192.168.1.0/24", "Gateway": "192.168.1.1" }]));
    let body = env.docker.creates()[0].clone();
    assert_eq!(body["HostConfig"]["NetworkMode"], "qnet-static-bond0-icv");
    assert!(body["HostConfig"].get("PortBindings").is_none());
    let ep = &body["NetworkingConfig"]["EndpointsConfig"]["qnet-static-bond0-icv"];
    assert_eq!(ep["IPAMConfig"]["IPv4Address"], "192.168.1.50");
    let mac = ep["MacAddress"].as_str().unwrap().to_string();
    assert!(mac.starts_with("02:42:"));
    let e = env.docker.env_of("icloud-vault");
    for x in ["ICV_HTTP_PORT=80", "ICV_HTTPS_PORT=443", "ICV_QPKG_MANAGER_URL=http://192.168.1.20:8080/IcloudVault/api/service/v1"] {
        assert!(e.contains(&x.to_string()), "{x} in {e:?}");
    }
    let (_, v) = env.page("GET", "/service", None);
    let d = &v["data"];
    assert_eq!(d["config"]["network"]["mac"], mac.as_str(), "the MAC address is kept in the settings");
    assert_eq!(d["config"]["network"]["nasHttpPort"], Value::Null);
    assert_eq!((d["address"]["ip"].as_str(), d["address"]["since"].clone()), (Some("192.168.1.50"), Value::Null));
    assert_eq!(d["address"]["network"]["name"], "Adapter 1+2");
    // Its own address answers ARP with its own MAC address: not a conflict for the page.
    env.lan_device("192.168.1.50", &mac);
    assert_eq!(env.page("POST", "/check/ip", Some(json!({ "iface": "bond0", "ip": "192.168.1.50" }))).1["data"]["available"], true);

    // Back to the NAS's address: the ports are mapped, the MAC address stays for later.
    let mut cfg = d["config"].clone();
    cfg["network"]["mode"] = json!("nas");
    cfg["network"]["nasHttpPort"] = json!(8484);
    cfg["network"]["nasHttpsPort"] = json!(8485);
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": cfg })));
    assert_eq!(status, 202, "{v}");
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(job["result"]["changed"], json!(["network", "ports"]));
    let body = env.docker.creates().last().unwrap().clone();
    assert_eq!(body["HostConfig"]["PortBindings"]["80/tcp"], json!([{ "HostPort": "8484" }]));
    let e = env.docker.env_of("icloud-vault");
    assert!(e.contains(&"ICV_PUBLIC_HTTP_PORT=8484".to_string()) && e.contains(&"ICV_PUBLIC_HTTPS_PORT=8485".to_string()), "{e:?}");
    assert!(e.contains(&"ICV_QPKG_MANAGER_URL=http://172.29.0.1:8080/IcloudVault/api/service/v1".to_string()));
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["config"]["network"]["mac"], mac.as_str());
}

#[test]
fn an_address_from_the_router() {
    let env = Env::new();
    // A network for DHCP on the interface is there already.
    env.docker.add_network(json!({ "Name": "qnet-dhcp-bond0-a1b2c3", "Driver": "qnet",
        "IPAM": { "Driver": "qnet", "Options": { "iface": "bond0" }, "Config": [{ "Subnet": "0.0.0.0/0" }] }, "Options": { "iface": "bond0" } }));
    let job = install_with(&env, env.own_config(""));
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(keys_of(&job), ["folders", "download", "create", "address", "verify"]);
    let address = job["steps"].as_array().unwrap().iter().find(|s| s["key"] == "address").unwrap().clone();
    assert_eq!(address["label"]["key"], "Get an address from the router");
    assert_eq!(address["detail"], json!({ "key": "The router gave {address}", "args": { "address": "192.168.1.101" } }));
    assert!(log_keys(&job).contains(&"Using the network {name} ({network})".to_string()));
    assert_eq!(env.docker.creates()[0]["HostConfig"]["NetworkMode"], "qnet-dhcp-bond0-a1b2c3");
    assert!(env.docker.creates()[0]["NetworkingConfig"]["EndpointsConfig"]["qnet-dhcp-bond0-a1b2c3"].get("IPAMConfig").is_none());

    let (_, v) = env.page("GET", "/service", None);
    let a = &v["data"]["address"];
    assert_eq!((a["ip"].as_str(), a["moved"].clone()), (Some("192.168.1.101"), Value::Null));
    assert!(a["since"].is_string());
    // The router gives another one: said once, until the page has shown it.
    env.docker.move_address("icloud-vault", "192.168.1.107");
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["address"]["moved"]["from"], "192.168.1.101");
    assert_eq!(v["data"]["address"]["ip"], "192.168.1.107");
    assert_eq!(env.page("POST", "/service/address/seen", None).0, 200);
    assert_eq!(env.page("GET", "/service", None).1["data"]["address"]["moved"], Value::Null);

    // An upgrade waits for the router as well.
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    env.release_service("0.1.5", DIGEST_A, None);
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "succeeded", "{job}");
    assert_eq!(keys_of(&job), ["download", "create", "address", "verify", "cleanup"]);
}

#[test]
fn a_router_that_gives_no_address() {
    let env = Env::new();
    env.docker.dhcp(None);
    let job = install_with(&env, env.own_config(""));
    assert_eq!(job["status"], "failed", "{job}");
    assert_eq!((job["failure"]["reason"].as_str(), job["failure"]["seconds"].as_u64()), (Some("address_timeout"), Some(2)));
    let steps = step_statuses(&job);
    assert_eq!(steps[3], ("address".to_string(), "failed".to_string()));
    assert_eq!(steps[4], ("remove".to_string(), "done".to_string()), "{steps:?}");
    assert_eq!(job["steps"][4]["label"]["key"], "Remove the container that did not start");
    std::thread::sleep(Duration::from_millis(300));
    assert!(env.docker.containers().is_empty());
    assert_eq!(env.page("GET", "/service", None).1["data"]["previousKind"], "failed");
}

#[test]
fn a_network_that_is_gone_changes_nothing() {
    let env = Env::new();
    env.install();
    let (_, v) = env.page("GET", "/service", None);
    let mut cfg = v["data"]["config"].clone();
    cfg["network"] = json!({ "mode": "own", "iface": "eth9", "ip": "", "mac": "", "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": null, "nasHttpsPort": null });
    let (status, v) = env.page("PUT", "/service/config", Some(json!({ "config": cfg })));
    assert_eq!(status, 422);
    assert_eq!(
        v["error"]["fields"]["network.iface"]["key"],
        "The NAS no longer has the network {network}. Choose a network again in Settings, or use the NAS's address."
    );
}

#[test]
fn certificate_and_other_folders() {
    let env = Env::new();
    let certs = env.root.join("share/CACHEDEV1_DATA/Photos/certs");
    std::fs::create_dir_all(&certs).unwrap();
    std::fs::write(certs.join("fullchain.pem"), "x").unwrap();
    std::fs::write(certs.join("privkey.pem"), "x").unwrap();
    std::fs::write(certs.join("notes.txt"), "x").unwrap();
    let inbox = env.root.join("share/CACHEDEV1_DATA/Photos/scan-inbox");
    std::fs::create_dir_all(&inbox).unwrap();
    let mut cfg = env.config();
    cfg["folders"]["photos"][0]["host"] = json!("/share/Photos/iCloud/backup");
    cfg["folders"]["certificates"] = json!("/share/Photos/certs");
    cfg["folders"]["extra"] = json!([
        { "host": "/share/Photos/scan-inbox", "container": "/mnt/scan-inbox", "readOnly": false },
        { "host": "/share/Photos/nowhere", "container": "/data/x", "readOnly": true },
    ]);
    let (_, v) = env.page("POST", "/check/folders", Some(json!({ "config": cfg })));
    let f = &v["data"]["fields"];
    assert_eq!(f["folders.certificates"]["level"], "info", "{f}");
    assert_eq!(f["folders.certificates"]["msg"]["args"], json!({ "count": 2, "fileName": "fullchain.pem", "user": "photos" }));
    assert_eq!(f["folders.extra.0.host"]["msg"]["key"], "The folder exists; the run-as user {user} can read it.");
    assert_eq!(f["folders.extra.1.host"]["msg"]["key"], "This folder does not exist. Create it in File Station, or choose another one.");
    assert_eq!(f["folders.extra.1.container"]["msg"]["args"]["what"], "data");
    let (status, v) = env.page("POST", "/service", Some(json!({ "config": cfg })));
    assert_eq!(status, 422, "{v}");

    cfg["folders"]["extra"] = json!([{ "host": "/share/Photos/scan-inbox", "container": "/mnt/scan-inbox", "readOnly": false }]);
    let job = install_with(&env, cfg);
    assert_eq!(job["status"], "succeeded", "{job}");
    let body = env.docker.creates()[0].clone();
    let mounts = body["HostConfig"]["Mounts"].as_array().unwrap().clone();
    assert!(
        mounts.contains(&json!({ "Type": "bind", "Source": "/share/Photos/certs", "Target": "/certs", "ReadOnly": true })),
        "{mounts:?}"
    );
    assert!(
        mounts.contains(&json!({ "Type": "bind", "Source": "/share/Photos/scan-inbox", "Target": "/mnt/scan-inbox", "ReadOnly": false }))
    );
    assert!(env.docker.env_of("icloud-vault").contains(&"ICV_CERT_DIRS=/certs".to_string()));
    assert!(!env.root.join("share/CACHEDEV1_DATA/Photos/nowhere").exists(), "other folders are never made");
}

#[test]
fn a_container_of_0_1_0_is_read_in_the_new_shape() {
    let env = Env::new();
    env.install();
    let old = r#"{"folders":{"data":"/share/Container/icloud-vault/data","cache":"/share/Container/icloud-vault/cache","photos":[{"host":"/share/Photos/iCloud","container":"/icloud"}]},"port":8484,"user":{"name":"photos","uid":1001,"gid":100}}"#;
    env.docker.set_label("icloud-vault", "icloud-vault-qnap.config", old);
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(
        v["data"]["config"]["network"],
        json!({ "mode": "nas", "iface": "", "ip": "", "mac": "", "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": 8484, "nasHttpsPort": 8485, "domain": "" })
    );
    assert_eq!(v["data"]["config"]["folders"]["certificates"], "");
    // An upgrade recreates it with both ports published.
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    env.release_service("0.1.5", DIGEST_A, None);
    env.page("POST", "/updates/check", None);
    let (_, v) = env.page("POST", "/upgrades", Some(json!({ "target": "service" })));
    let job = env.wait_job(v["data"]["jobId"].as_str().unwrap());
    assert_eq!(job["status"], "succeeded", "{job}");
    let body = env.docker.creates().last().unwrap().clone();
    assert_eq!(body["HostConfig"]["PortBindings"]["8485/tcp"], json!([{ "HostPort": "8485" }]));
    assert_eq!(body["Hostname"], "icloud-vault", "a host name of its own, with the NAS's address too");
}

// ---------------------------------------------------------------------------------------------------------------
// The ports the website asks for

fn ports_request(env: &Env, token: &str, id: &str, http: u16, https: u16) -> (u16, Value) {
    env.service(
        token,
        "POST",
        "/network/ports",
        Some(json!({ "id": id, "httpPort": http, "httpsPort": https, "healthTimeoutSeconds": 120, "stopTimeoutSeconds": 90 })),
    )
}

fn wait_ports(env: &Env, token: &str, id: &str, state: &str) -> Value {
    for _ in 0..300 {
        let (_, v) = env.service(token, "GET", &format!("/network/ports/{id}"), None);
        if v["state"] == state {
            return v;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{id} never reached {state}");
}

#[test]
fn the_website_changes_its_ports() {
    let env = Env::new();
    // The HTTPS port is mapped to another number on the NAS.
    let mut cfg = env.config();
    cfg["network"]["nasHttpsPort"] = json!(9443);
    let job = install_with(&env, cfg);
    assert_eq!(job["status"], "succeeded", "{job}");
    let token = env.token();
    assert_eq!(env.service(&token, "GET", "/info", None).1["capabilities"], json!(["ports"]));
    let (status, v) = env.service(&token, "GET", "/network", None);
    assert_eq!(status, 200);
    assert_eq!(
        v,
        json!({ "mode": "nas", "addressing": null, "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": 8484, "nasHttpsPort": 9443,
                "minPort": 1, "maxPort": 65535, "minNasPort": 1024 })
    );

    // Checks while someone types.
    env.docker.other_container("homebridge", 8581);
    let check = |http: u16, https: u16| {
        env.service(&token, "POST", "/network/ports/check", Some(json!({ "httpPort": http, "httpsPort": https }))).1
    };
    let v = check(8581, 8486);
    assert_eq!(v["ok"], false);
    assert_eq!(v["problems"]["httpPort"], json!({ "code": "in_use", "by": "container", "name": "homebridge" }));
    assert_eq!(
        v["result"],
        json!({ "httpPort": 8581, "httpsPort": 8486, "nasHttpPort": 8581, "nasHttpsPort": 9443, "addressChanges": true })
    );
    assert_eq!(check(80, 8485)["problems"]["httpPort"]["code"], "reserved");
    assert_eq!(check(9000, 8485)["problems"]["httpPort"], json!({ "code": "in_use", "by": "program", "name": null }));
    assert_eq!(check(8484, 8484)["problems"]["httpsPort"]["code"], "same");
    let v = check(8484, 443);
    assert_eq!((v["ok"].as_bool(), v["result"]["nasHttpsPort"].as_u64()), (Some(true), Some(9443)), "a NAS side mapped apart stays: {v}");
    assert_eq!(v["result"]["addressChanges"], false);
    assert_eq!(env.service(&token, "POST", "/network/ports/check", Some(json!({ "httpPort": "x" }))).0, 422);

    // Refused requests change nothing.
    let (status, v) = ports_request(&env, &token, "p1", 8581, 8485);
    assert_eq!((status, v), (409, json!({ "code": "port_in_use", "field": "httpPort", "by": "container", "name": "homebridge" })));
    let (status, v) = ports_request(&env, &token, "p1", 0, 8485);
    assert_eq!((status, v["code"].as_str(), v["reason"].as_str()), (422, Some("invalid_port"), Some("out_of_range")));
    assert_eq!(ports_request(&env, &token, "p1", 8484, 8485).1["code"], "unchanged");

    // Prepared, then proceeded.
    let (status, v) = ports_request(&env, &token, "p1764000000000", 8500, 443);
    assert_eq!(status, 202, "{v}");
    assert_eq!(v["state"], "ready");
    assert_eq!(v["from"], json!({ "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": 8484, "nasHttpsPort": 9443 }));
    assert_eq!(v["to"], json!({ "httpPort": 8500, "httpsPort": 443, "nasHttpPort": 8500, "nasHttpsPort": 9443 }));
    assert_eq!(ports_request(&env, &token, "p2", 8501, 8485).1["code"], "busy");
    assert_eq!(env.page("POST", "/service/stop", None).1["error"]["code"], "busy");
    let page = env.wait_status("p1764000000000", "waiting");
    assert_eq!((page["kind"].as_str(), page["origin"].as_str()), (Some("ports"), Some("service")));
    assert_eq!(page["ports"]["to"]["httpsPort"], 443);
    assert_eq!(env.service(&token, "GET", "/upgrades/p1764000000000", None).0, 404, "not an upgrade");
    let (status, v) = env.service(&token, "POST", "/network/ports/p1764000000000/proceed", Some(json!({})));
    assert_eq!((status, v["state"].as_str()), (202, Some("running")));
    let done = wait_ports(&env, &token, "p1764000000000", "succeeded");
    assert!(done["stoppedAt"].is_string() && done["restartedAt"].is_string());
    let log: Vec<&str> = done["log"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
    assert!(log.iter().any(|l| l.ends_with(" Checked 8500: free")), "{log:?}");
    let job = env.wait_job("p1764000000000");
    assert_eq!(keys_of(&job), ["check", "stop", "create", "verify", "cleanup"]);
    assert_eq!(job["result"]["changed"], json!(["ports"]));
    let token = env.token();
    let e = env.docker.env_of("icloud-vault");
    for x in ["ICV_HTTP_PORT=8500", "ICV_HTTPS_PORT=443", "ICV_PUBLIC_HTTPS_PORT=9443"] {
        assert!(e.contains(&x.to_string()), "{x} in {e:?}");
    }
    assert!(!e.iter().any(|x| x.starts_with("ICV_PUBLIC_HTTP_PORT=")));
    let (_, v) = env.page("GET", "/service", None);
    assert_eq!(v["data"]["config"]["network"]["nasHttpPort"], 8500);
    assert_eq!(env.service(&token, "GET", "/network/ports/p1764000000000", None).1["state"], "succeeded", "kept for the new container");
}

#[test]
fn a_change_of_ports_without_proceed_is_cancelled() {
    let env = Env::new();
    env.install();
    let token = env.token();
    assert_eq!(ports_request(&env, &token, "p5", 8500, 8485).0, 202);
    let v = wait_ports(&env, &token, "p5", "cancelled");
    assert_eq!(v["failure"], Value::Null);
    assert_eq!(env.service(&token, "POST", "/network/ports/p5/proceed", Some(json!({}))).1["code"], "wrong_state");
    assert_eq!(env.docker.creates().len(), 1, "nothing changed");

    assert_eq!(ports_request(&env, &token, "p6", 8500, 8485).0, 202);
    let (status, v) = env.service(&token, "DELETE", "/network/ports/p6", None);
    assert_eq!((status, v["state"].as_str()), (200, Some("cancelled")));
    assert_eq!(env.wait_job("p6")["status"], "cancelled");
    assert_eq!(env.service(&token, "GET", "/network/ports/nope", None).0, 404);
}

#[test]
fn a_change_of_ports_and_an_upgrade_exclude_each_other() {
    let env = Env::new();
    env.install();
    let token = env.token();
    env.docker.offer(&format!("{REPO}@{DIGEST_A}"), Image::good("0.1.5"));
    let upgrade = |id: &str| {
        env.service(
            &token,
            "POST",
            "/upgrades",
            Some(json!({ "id": id, "from": "0.1.1", "to": "0.1.5", "image": format!("{REPO}@{DIGEST_A}"),
                         "healthTimeoutSeconds": 120, "stopTimeoutSeconds": 90 })),
        )
    };
    // A change of ports waiting for proceed: an upgrade has to wait.
    assert_eq!(ports_request(&env, &token, "p11", 8500, 8485).0, 202);
    let (status, v) = upgrade("u11");
    assert_eq!((status, v["code"].as_str()), (409, Some("busy")), "{v}");
    env.service(&token, "DELETE", "/network/ports/p11", None);
    assert_eq!(env.wait_job("p11")["status"], "cancelled");
    // An upgrade being prepared: a change of ports has to wait.
    let (status, v) = upgrade("u12");
    assert_eq!(status, 202, "{v}");
    let (status, v) = ports_request(&env, &token, "p12", 8500, 8485);
    assert_eq!((status, v["code"].as_str()), (409, Some("busy")), "{v}");
    env.service(&token, "DELETE", "/upgrades/u12", None);
    let _ = env.wait_job("u12");
}

#[test]
fn a_port_taken_in_the_meantime_fails_or_rolls_back() {
    let env = Env::new();
    env.install();
    let token = env.token();
    // Taken between the request and proceed: found by the check after proceed.
    assert_eq!(ports_request(&env, &token, "p7", 8500, 8485).0, 202);
    wait_ports(&env, &token, "p7", "ready");
    env.docker.other_container("immich", 8500);
    env.service(&token, "POST", "/network/ports/p7/proceed", Some(json!({})));
    let v = wait_ports(&env, &token, "p7", "failed");
    assert_eq!(
        (v["failure"]["reason"].as_str(), v["failure"]["field"].as_str(), v["failure"]["port"].as_u64(), v["failure"]["name"].as_str()),
        (Some("port_in_use"), Some("httpPort"), Some(8500), Some("immich"))
    );
    assert_eq!(env.docker.creates().len(), 1, "nothing changed");

    // Taken while the container is replaced: the previous ports come back.
    assert_eq!(ports_request(&env, &token, "p8", 8510, 8485).0, 202);
    wait_ports(&env, &token, "p8", "ready");
    env.docker.take_on_start(8510);
    env.service(&token, "POST", "/network/ports/p8/proceed", Some(json!({})));
    let v = wait_ports(&env, &token, "p8", "rolled_back");
    assert_eq!((v["failure"]["reason"].as_str(), v["failure"]["field"].as_str()), (Some("port_in_use"), Some("httpPort")));
    let (_, s) = env.page("GET", "/service", None);
    assert_eq!(s["data"]["config"]["network"]["httpPort"], 8484);
    assert_eq!(s["data"]["container"]["status"], "running");
}
