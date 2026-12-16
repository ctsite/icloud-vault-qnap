//! What the administrator chooses (docs/api.md, "Config"), how a whole config is checked before a write, and the
//! container made from it.

use crate::error::{ApiError, Fields};
use crate::msg::Msg;
use crate::net::{self, Interface, Probe};
use crate::rules::{self, CERTS};
use crate::sys::{self, NasUser};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io;

pub const SHARE: &str = "/share";
/// The service's container, and its host name when it has no domain name.
pub const DEFAULT_NAME: &str = "icloud-vault";
pub const LABEL_MANAGED: &str = "icloud-vault-qnap.managed";
pub const LABEL_CONFIG: &str = "icloud-vault-qnap.config";
pub const MAX_PHOTO_FOLDERS: usize = 8;
pub const MAX_EXTRA_FOLDERS: usize = 8;
/// The ports on the NAS a mapping may use.
pub const MIN_PORT: u16 = 1024;
pub const MAX_PORT: u16 = 65535;
/// Vault for iCloud's own ports when it shares the NAS's address (with its own address the page starts from 80 and
/// 443).
pub const SHARED_PORTS: (u16, u16) = (8484, 8485);
/// Seconds the service gets to stop (`docker stop -t`), as the container's own stop timeout.
pub const STOP_TIMEOUT: u32 = 60;
/// The longest host name Linux gives a container.
const MAX_HOSTNAME: usize = 64;

/// The name of the service's container: `icloud-vault`, or in a debug build the one `ICVQ_CONTAINER_NAME` gives (the
/// tests' container on a daemon that runs other containers too). A release build always has `icloud-vault`.
pub fn name() -> &'static str {
    static NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    NAME.get_or_init(|| container_name(crate::util::test_env("ICVQ_CONTAINER_NAME")))
}

/// The name an upgrade or a change of settings keeps the old container under: [`name`] and `-previous`.
pub fn previous_name() -> &'static str {
    static PREVIOUS: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    PREVIOUS.get_or_init(|| format!("{}-previous", name()))
}

/// The address of the NAS the container's ports are published on: none (every address), or in a debug build the
/// loopback address `ICVQ_PUBLISH_ADDRESS` gives (the tests' container on a NAS that is in use, reachable from the NAS
/// only). A release build publishes on every address.
pub fn publish_address() -> Option<&'static str> {
    static ADDRESS: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    ADDRESS.get_or_init(|| loopback_address(crate::util::test_env("ICVQ_PUBLISH_ADDRESS"))).as_deref()
}

/// The switch's value when it is a loopback IP address (127.0.0.0/8 or ::1), as Docker takes it; else none.
fn loopback_address(switch: Option<String>) -> Option<String> {
    let ip: std::net::IpAddr = switch?.parse().ok()?;
    ip.is_loopback().then(|| ip.to_string())
}

/// The container's name from the switch's value: one Docker accepts (`[a-zA-Z0-9][a-zA-Z0-9_.-]+`, short enough to
/// take `-previous`), else `icloud-vault`.
fn container_name(switch: Option<String>) -> String {
    let ok = |n: &str| {
        let b = n.as_bytes();
        (2..=128).contains(&b.len())
            && b[0].is_ascii_alphanumeric()
            && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
    };
    switch.filter(|n| ok(n)).unwrap_or_else(|| DEFAULT_NAME.to_string())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhotoFolder {
    pub host: String,
    pub container: String,
}

fn yes() -> bool {
    true
}

/// Another folder of the NAS for Vault for iCloud to read (or, when it is not read-only, to write).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtraFolder {
    pub host: String,
    pub container: String,
    #[serde(default = "yes")]
    pub read_only: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Folders {
    pub data: String,
    pub cache: String,
    pub photos: Vec<PhotoFolder>,
    /// The HTTPS certificate folder (read-only at `/certs`); empty when there is none.
    #[serde(default)]
    pub certificates: String,
    #[serde(default)]
    pub extra: Vec<ExtraFolder>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserRef {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
}

/// Whose address the website has: the NAS's (ports mapped from the NAS), or its own on the home network.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Nas,
    Own,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    pub mode: Mode,
    /// The NAS interface of the own address (kept while the NAS's address is used, for going back).
    #[serde(default)]
    pub iface: String,
    /// The own fixed address; empty for DHCP.
    #[serde(default)]
    pub ip: String,
    /// The own address's MAC address, kept through every recreate so the router knows it.
    #[serde(default)]
    pub mac: String,
    /// The ports Vault for iCloud listens on (its website changes them).
    pub http_port: u16,
    pub https_port: u16,
    /// The NAS's side of the mapping, with the NAS's address only.
    #[serde(default)]
    pub nas_http_port: Option<u16>,
    #[serde(default)]
    pub nas_https_port: Option<u16>,
    /// The domain name the page opens the website with (`photos.example.com`); empty when there is none. It is saved
    /// at once and never a reason to recreate the container; the next container made takes it as its host name.
    #[serde(default)]
    pub domain: String,
}

impl Network {
    /// The NAS's address, both sides on the same numbers.
    pub fn shared(http: u16, https: u16) -> Network {
        Network {
            mode: Mode::Nas,
            iface: String::new(),
            ip: String::new(),
            mac: String::new(),
            http_port: http,
            https_port: https,
            nas_http_port: Some(http),
            nas_https_port: Some(https),
            domain: String::new(),
        }
    }

    pub fn own(&self) -> bool {
        self.mode == Mode::Own
    }

    pub fn dhcp(&self) -> bool {
        self.own() && self.ip.trim().is_empty()
    }

    /// The ports people use: the NAS's side of the mapping, or Vault for iCloud's own.
    pub fn public_ports(&self) -> (u16, u16) {
        match self.mode {
            Mode::Nas => (self.nas_http_port.unwrap_or(self.http_port), self.nas_https_port.unwrap_or(self.https_port)),
            Mode::Own => (self.http_port, self.https_port),
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub folders: Folders,
    pub network: Network,
    pub user: UserRef,
}

/// A config as it is read: the shape of this version, or that of 0.1.0 (one `port`, the NAS's address).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigIn {
    folders: Folders,
    #[serde(default)]
    network: Option<Network>,
    #[serde(default)]
    port: Option<u16>,
    user: UserRef,
}

impl From<ConfigIn> for Config {
    fn from(c: ConfigIn) -> Config {
        let network = c.network.unwrap_or_else(|| {
            let http = c.port.unwrap_or(SHARED_PORTS.0);
            let https = if http == SHARED_PORTS.1 { SHARED_PORTS.1 + 1 } else { SHARED_PORTS.1 };
            Network::shared(http, https)
        });
        Config { folders: c.folders, network, user: c.user }
    }
}

impl<'de> Deserialize<'de> for Config {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Config, D::Error> {
        ConfigIn::deserialize(d).map(Config::from)
    }
}

impl Config {
    /// The folders the package makes when they are missing, and gives to the run-as user, with their field paths.
    pub fn folder_fields(&self) -> Vec<(String, String)> {
        let mut out =
            vec![("folders.data".to_string(), self.folders.data.clone()), ("folders.cache".to_string(), self.folders.cache.clone())];
        for (i, p) in self.folders.photos.iter().enumerate() {
            out.push((format!("folders.photos.{i}.host"), p.host.clone()));
        }
        out
    }

    /// What differs between two configs, as `apply`'s result names it.
    pub fn changes(&self, to: &Config) -> Vec<&'static str> {
        let (a, b) = (&self.network, &to.network);
        let mut out = Vec::new();
        let place =
            |n: &Network| (n.mode, if n.own() { (n.iface.clone(), n.ip.trim().to_string(), n.mac.clone()) } else { Default::default() });
        if place(a) != place(b) {
            out.push("network");
        }
        let ports = |n: &Network| (n.http_port, n.https_port, n.public_ports());
        if ports(a) != ports(b) {
            out.push("ports");
        }
        let (f, g) = (&self.folders, &to.folders);
        if (&f.data, &f.cache, &f.photos) != (&g.data, &g.cache, &g.photos) {
            out.push("folders");
        }
        if f.certificates != g.certificates {
            out.push("certificates");
        }
        if f.extra != g.extra {
            out.push("extra");
        }
        if self.user != to.user {
            out.push("user");
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------------------------
// What a check needs to know about the NAS

/// The NAS around a config: its ports, networks, the other containers and its users. `service::Live` asks Docker
/// and QTS; the tests give their own.
pub trait World {
    /// Who uses `port` on the NAS (never this package's own container): `qts`, `container` or `process`, its name
    /// when it is known, and the message; `None` when it is free.
    fn port_user(&self, port: u16) -> Option<(&'static str, Option<String>, Msg)>;
    fn port_problem(&self, port: u16) -> Option<Msg> {
        self.port_user(port).map(|(_, _, m)| m)
    }
    fn interfaces(&self) -> Vec<Interface>;
    /// The other containers, on both daemons, stopped ones too: their names and the addresses they are set to or have.
    fn addresses(&self) -> Vec<(String, Vec<String>)>;
    /// The MAC addresses the other containers use.
    fn macs(&self) -> Vec<String>;
    /// Who answers for `ip` on the network of `on`.
    fn probe(&self, on: &Interface, ip: &str) -> Probe;
    fn users(&self) -> Vec<NasUser>;
}

fn port_range() -> Msg {
    msg!("Enter a port from {min} to {max}", min = 1, max = MAX_PORT)
}

fn nas_port_low() -> Msg {
    msg!("The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.")
}

/// The NAS's side of a mapping: in range, and free.
pub fn nas_port_problem(world: &dyn World, port: u16) -> Option<Msg> {
    if port < MIN_PORT {
        return Some(nas_port_low());
    }
    world.port_problem(port)
}

pub fn network_gone(name: &str) -> Msg {
    msg!("The NAS no longer has the network {network}. Choose a network again in Settings, or use the NAS's address.", network = name)
}

/// The first two free ports on the NAS from `from` on (the second after the first).
pub fn free_pair(world: &dyn World, from: (u16, u16)) -> (u16, u16) {
    let free = |p: u16| nas_port_problem(world, p).is_none();
    let http = (from.0..=MAX_PORT).take(2000).find(|p| free(*p)).unwrap_or(from.0);
    let start = if from.1 > http { from.1 } else { http.saturating_add(1) };
    let https = (start..=MAX_PORT).take(2000).find(|p| *p != http && free(*p)).unwrap_or(start);
    (http, https)
}

/// The NAS's side for Vault for iCloud's ports when it moves to the NAS's address: the same numbers when the NAS can
/// use them, else 8484 and 8485 or the next free pair.
pub fn nas_ports_for(world: &dyn World, http: u16, https: u16) -> (u16, u16) {
    let usable = |p: u16| nas_port_problem(world, p).is_none();
    if http != https && usable(http) && usable(https) { (http, https) } else { free_pair(world, SHARED_PORTS) }
}

/// The MAC address of a config: its own when it has a valid one, else a new one no other container has.
pub fn mac_for(world: &dyn World, mac: &str, remembered: Option<String>) -> String {
    let taken = world.macs();
    if let Some(m) = net::normalize_mac(mac) {
        return m;
    }
    if let Some(m) = remembered.and_then(|m| net::normalize_mac(&m)).filter(|m| !taken.contains(m)) {
        return m;
    }
    net::new_mac(|m| taken.iter().any(|t| t == m))
}

/// The network rules, by field; `current` is the config the container runs with (what it holds already counts as
/// its own). The address on the network is asked only when it is new.
fn network_problems(n: &mut Network, world: &dyn World, current: Option<&Network>, problems: &mut Fields) {
    if n.http_port == 0 {
        problems.insert("network.httpPort".into(), port_range());
    }
    if n.https_port == 0 {
        problems.insert("network.httpsPort".into(), port_range());
    }
    if n.http_port == n.https_port {
        problems.insert("network.httpsPort".into(), msg!("The website and HTTPS can't use the same port."));
    }
    match n.mode {
        Mode::Nas => {
            let (http, https) = (n.nas_http_port.unwrap_or(n.http_port), n.nas_https_port.unwrap_or(n.https_port));
            n.nas_http_port = Some(http);
            n.nas_https_port = Some(https);
            if let Some(m) = nas_port_problem(world, http) {
                problems.insert("network.nasHttpPort".into(), m);
            }
            if http == https {
                problems.insert("network.nasHttpsPort".into(), msg!("The website and HTTPS can't use the same port on the NAS."));
            } else if let Some(m) = nas_port_problem(world, https) {
                problems.insert("network.nasHttpsPort".into(), m);
            }
        }
        Mode::Own => {
            n.nas_http_port = None;
            n.nas_https_port = None;
            n.ip = n.ip.trim().to_string();
            let ifaces = world.interfaces();
            let Some(on) = ifaces.iter().find(|i| i.iface == n.iface) else {
                let m = if n.iface.is_empty() { msg!("Choose a network") } else { network_gone(&n.iface) };
                problems.insert("network.iface".into(), m);
                return;
            };
            if n.ip.is_empty() {
                return;
            }
            if let Some(m) = net::address_problem(&n.ip, on) {
                problems.insert("network.ip".into(), m);
                return;
            }
            n.ip = n.ip.parse::<std::net::Ipv4Addr>().map(|a| a.to_string()).unwrap_or_else(|_| n.ip.clone());
            if let Some(name) = net::address_user(&n.ip, &world.addresses(), &[]) {
                problems.insert("network.ip".into(), net::used_by_container(name));
                return;
            }
            let held = current.is_some_and(|c| c.own() && c.iface == n.iface && c.ip == n.ip);
            if !held
                && let Probe::Answered(mac) = world.probe(on, &n.ip)
                && mac != n.mac
            {
                problems.insert("network.ip".into(), net::used_on_the_network(&mac));
            }
        }
    }
}

/// Checks a whole config for a write (install or apply); returns it with the paths normalised, the user's ids as QTS
/// has them now, a MAC address for an own address, and only the fields of its network mode.
pub fn validate(
    mut config: Config,
    world: &dyn World,
    current: Option<&Config>,
    remembered_mac: Option<String>,
) -> Result<Config, ApiError> {
    let mut problems = rules::folder_problems(&mut config, true);
    let n = config.folders.photos.len();
    if n == 0 {
        problems.insert("folders.photos.0.host".into(), msg!("Choose a folder"));
    }
    if n > MAX_PHOTO_FOLDERS || config.folders.extra.len() > MAX_EXTRA_FOLDERS {
        return Err(ApiError::bad_request());
    }
    let mut seen = Vec::new();
    for (i, p) in config.folders.photos.iter().enumerate() {
        if !photo_mount_ok(&p.container) || seen.contains(&p.container) {
            return Err(ApiError::bad_request().with_details(json!({ "field": format!("folders.photos.{i}.container") })));
        }
        seen.push(p.container.clone());
    }
    problems.extend(rules::place_problems(&config));
    // A link out of the shared folders is read only.
    for x in config.folders.extra.iter_mut() {
        let real = std::fs::canonicalize(sys::host(&x.host)).ok().and_then(|r| sys::unhost(&r));
        if real.is_some_and(|r| !rules::is_within(&r, SHARE)) {
            x.read_only = true;
        }
    }
    network_problems(&mut config.network, world, current.map(|c| &c.network), &mut problems);
    config.network.domain = net::normalize_domain(&config.network.domain);
    if let Some(m) = net::domain_problem(&config.network.domain) {
        problems.insert("network.domain".into(), m);
    }
    if config.network.own() || !config.network.mac.is_empty() {
        let mac = mac_for(world, &config.network.mac, remembered_mac);
        if config.network.own() && world.macs().contains(&mac) {
            return Err(ApiError::bad_request().with_details(json!({ "field": "network.mac" })));
        }
        config.network.mac = mac;
    }
    if config.user.name.trim().is_empty() {
        problems.insert("user".into(), msg!("Choose a NAS user"));
    } else {
        match world.users().into_iter().find(|u| u.name == config.user.name) {
            Some(u) => {
                config.user.uid = u.uid;
                config.user.gid = u.gid;
            }
            None => {
                problems.insert("user".into(), msg!("This NAS user no longer exists"));
            }
        }
    }
    if problems.is_empty() { Ok(config) } else { Err(ApiError::validation(problems)) }
}

/// The container's host name: its domain name when there is one Linux can take as a host name (64 characters at
/// most), else `icloud-vault`.
pub fn hostname_for(domain: &str) -> String {
    if !domain.is_empty() && domain.len() <= MAX_HOSTNAME && net::domain_problem(domain).is_none() {
        domain.to_string()
    } else {
        DEFAULT_NAME.to_string()
    }
}

/// The container paths of the photo folders: `/icloud`, `/icloud<n>` (2–99), each once.
pub fn photo_mount_ok(p: &str) -> bool {
    if p == "/icloud" {
        return true;
    }
    p.strip_prefix("/icloud")
        .and_then(|n| (!n.starts_with('0')).then(|| n.parse::<u32>().ok()).flatten())
        .is_some_and(|n| (2..=99).contains(&n))
}

/// What the wizard starts from: folders in `/share/Container/icloud-vault` (or in the first shared folder when there
/// is no `Container`), the NAS's address with 8484 and 8485 or the next free pair (the same numbers on both sides),
/// the default network and the MAC address an own address would have, and the first user that is not `admin`.
pub fn defaults(world: &dyn World, mac: String) -> Config {
    let base = if sys::host("/share/Container").is_dir() {
        "/share/Container/icloud-vault".to_string()
    } else {
        let mut shares: Vec<String> = std::fs::read_dir(sys::host(SHARE))
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| rules::text_problem(&format!("/share/{n}")).is_none() && !n.ends_with("_DATA") && n != "homes" && n != "external")
            .filter(|n| sys::host(&format!("/share/{n}")).is_dir())
            .collect();
        shares.sort();
        let first = if shares.iter().any(|s| s == "Public") {
            "Public".to_string()
        } else {
            shares.first().cloned().unwrap_or_else(|| "Public".into())
        };
        format!("/share/{first}/icloud-vault")
    };
    let (http, https) = free_pair(world, SHARED_PORTS);
    let mut network = Network::shared(http, https);
    network.iface = world.interfaces().into_iter().find(|i| i.default).map(|i| i.iface).unwrap_or_default();
    network.mac = mac;
    let users = world.users();
    let user = users.iter().find(|u| u.uid != 0).or(users.first());
    Config {
        folders: Folders {
            data: format!("{base}/data"),
            cache: format!("{base}/cache"),
            photos: vec![PhotoFolder { host: format!("{base}/icloud"), container: "/icloud".into() }],
            certificates: String::new(),
            extra: Vec::new(),
        },
        network,
        user: user.map(|u| UserRef { name: u.name.clone(), uid: u.uid, gid: u.gid }).unwrap_or(UserRef {
            name: "admin".into(),
            uid: 0,
            gid: 0,
        }),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The container

/// What a container is made of besides the config: the image, the secret shared with the service, where the
/// service reaches this manager, the `qnet` network of an own address, and limits carried over from the container
/// it replaces.
pub struct Make<'a> {
    pub config: &'a Config,
    pub image: &'a str,
    pub token: &'a str,
    pub manager_url: &'a str,
    pub network: Option<&'a str>,
    pub limits: Option<&'a Value>,
}

/// The body of `POST /containers/create`, its ports published on [`publish_address`].
pub fn create_body(m: &Make) -> Value {
    create_body_on(m, publish_address())
}

/// One port of the NAS for a port of the container: on every address of the NAS, or on `address` only.
fn binding(port: u16, address: Option<&str>) -> Value {
    match address {
        Some(ip) => json!([{ "HostIp": ip, "HostPort": port.to_string() }]),
        None => json!([{ "HostPort": port.to_string() }]),
    }
}

fn create_body_on(m: &Make, address: Option<&str>) -> Value {
    let c = m.config;
    let n = &c.network;
    let mut mounts = vec![
        json!({ "Type": "bind", "Source": c.folders.data, "Target": "/data" }),
        json!({ "Type": "bind", "Source": c.folders.cache, "Target": "/cache" }),
    ];
    for p in &c.folders.photos {
        mounts.push(json!({ "Type": "bind", "Source": p.host, "Target": p.container }));
    }
    let certs = !c.folders.certificates.is_empty();
    if certs {
        mounts.push(json!({ "Type": "bind", "Source": c.folders.certificates, "Target": CERTS, "ReadOnly": true }));
    }
    for x in &c.folders.extra {
        mounts.push(json!({ "Type": "bind", "Source": x.host, "Target": x.container, "ReadOnly": x.read_only }));
    }
    let roots: Vec<&str> = c.folders.photos.iter().map(|p| p.container.as_str()).collect();
    let (http, https) = (format!("{}/tcp", n.http_port), format!("{}/tcp", n.https_port));
    let mut host_config = json!({
        "Mounts": mounts,
        "RestartPolicy": { "Name": "unless-stopped", "MaximumRetryCount": 0 },
        "Tmpfs": { "/tmp": "rw,nosuid,nodev,size=512m" },
        "LogConfig": { "Type": "json-file", "Config": { "max-size": "10m", "max-file": "3" } },
    });
    let mut env = vec![
        format!("PUID={}", c.user.uid),
        format!("PGID={}", c.user.gid),
        format!("TZ={}", sys::timezone()),
        format!("ICV_BACKUP_ROOTS={}", roots.join(":")),
        format!("ICV_HTTP_PORT={}", n.http_port),
        format!("ICV_HTTPS_PORT={}", n.https_port),
    ];
    let mut body = json!({
        "Image": m.image,
        "Labels": {
            LABEL_MANAGED: "1",
            LABEL_CONFIG: serde_json::to_string(c).unwrap_or_default(),
        },
        "ExposedPorts": { http.clone(): {}, https.clone(): {} },
        "StopTimeout": STOP_TIMEOUT,
        "Hostname": hostname_for(&n.domain),
    });
    match (n.mode, m.network) {
        (Mode::Own, Some(network)) => {
            host_config["NetworkMode"] = json!(network);
            let mut endpoint = serde_json::Map::new();
            if !n.ip.is_empty() {
                endpoint.insert("IPAMConfig".into(), json!({ "IPv4Address": n.ip }));
            }
            if !n.mac.is_empty() {
                endpoint.insert("MacAddress".into(), json!(n.mac));
            }
            let mut endpoints = serde_json::Map::new();
            endpoints.insert(network.to_string(), Value::Object(endpoint));
            body["NetworkingConfig"] = json!({ "EndpointsConfig": endpoints });
        }
        _ => {
            let (nas_http, nas_https) = n.public_ports();
            host_config["PortBindings"] = json!({
                http: binding(nas_http, address),
                https: binding(nas_https, address),
            });
            // The ports people use, when they are not the ones the service listens on (its redirects and links).
            if nas_http != n.http_port {
                env.push(format!("ICV_PUBLIC_HTTP_PORT={nas_http}"));
            }
            if nas_https != n.https_port {
                env.push(format!("ICV_PUBLIC_HTTPS_PORT={nas_https}"));
            }
        }
    }
    if certs {
        env.push(format!("ICV_CERT_DIRS={CERTS}"));
    }
    env.push(format!("ICV_QPKG_MANAGER_URL={}", m.manager_url));
    env.push(format!("ICV_QPKG_TOKEN={}", m.token));
    if let Some(old) = m.limits {
        for k in ["Memory", "MemorySwap", "MemoryReservation", "NanoCpus", "CpuShares", "CpuQuota", "CpuPeriod", "CpusetCpus", "PidsLimit"]
        {
            let v = &old[k];
            let set = match v {
                Value::Number(n) => n.as_i64().is_some_and(|n| n != 0),
                Value::String(s) => !s.is_empty(),
                _ => false,
            };
            if set {
                host_config[k] = v.clone();
            }
        }
    }
    body["Env"] = json!(env);
    body["HostConfig"] = host_config;
    body
}

/// The config a managed container was made from (its label), in this version's shape.
pub fn config_of(inspect: &Value) -> Option<Config> {
    let label = inspect["Config"]["Labels"][LABEL_CONFIG].as_str()?;
    serde_json::from_str(label).ok()
}

/// A value of the container's environment.
pub fn env_of(inspect: &Value, name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    inspect["Config"]["Env"].as_array()?.iter().filter_map(Value::as_str).find_map(|e| e.strip_prefix(&prefix)).map(str::to_string)
}

/// A new secret for the service: 32 random bytes in hex.
pub fn new_token() -> io::Result<String> {
    Ok(crate::util::hex(&crate::util::random_bytes(32)?))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn the_tests_name_the_container() {
        assert_eq!(container_name(None), "icloud-vault");
        assert_eq!(container_name(Some("vault-under-test".into())), "vault-under-test");
        assert_eq!(container_name(Some("Vault_2.test".into())), "Vault_2.test");
        for bad in ["", "v", "-vault", ".vault", "vault test", "vault/test", "vault:test", &"v".repeat(129)] {
            assert_eq!(container_name(Some(bad.to_string())), "icloud-vault", "{bad}");
        }
        // Without the switch (as in every release build).
        assert_eq!(name(), "icloud-vault");
        assert_eq!(previous_name(), "icloud-vault-previous");
        assert_eq!(hostname_for(""), "icloud-vault");
    }

    pub fn cfg() -> Config {
        Config {
            folders: Folders {
                data: "/share/Container/icloud-vault/data".into(),
                cache: "/share/Container/icloud-vault/cache".into(),
                photos: vec![
                    PhotoFolder { host: "/share/Photos/iCloud".into(), container: "/icloud".into() },
                    PhotoFolder { host: "/share/Archive/iCloud".into(), container: "/icloud2".into() },
                ],
                certificates: String::new(),
                extra: Vec::new(),
            },
            network: Network::shared(8484, 8485),
            user: UserRef { name: "photos".into(), uid: 1001, gid: 100 },
        }
    }

    /// A NAS where QTS has 8080, a container `homebridge` has 192.168.1.30, 8484 and 8600, and a device answers at
    /// 192.168.1.40.
    pub struct Fake;

    impl World for Fake {
        fn port_user(&self, port: u16) -> Option<(&'static str, Option<String>, Msg)> {
            match port {
                8080 => Some(("qts", Some("QTS".into()), msg!("QTS's own pages use this port. Choose another one."))),
                8600 | 8484 => Some((
                    "container",
                    Some("homebridge".into()),
                    msg!("The container {name} uses this port. Choose another one.", name = "homebridge"),
                )),
                _ => None,
            }
        }
        fn interfaces(&self) -> Vec<Interface> {
            vec![net::tests::lan()]
        }
        fn addresses(&self) -> Vec<(String, Vec<String>)> {
            vec![("homebridge".into(), vec!["192.168.1.30".into()])]
        }
        fn macs(&self) -> Vec<String> {
            vec!["02:42:00:00:00:30".into()]
        }
        fn probe(&self, _: &Interface, ip: &str) -> Probe {
            if ip == "192.168.1.40" { Probe::Answered("a4:83:e7:12:9c:01".into()) } else { Probe::Silent }
        }
        fn users(&self) -> Vec<NasUser> {
            vec![NasUser { name: "photos".into(), uid: 1001, gid: 100, group: "everyone".into(), admin: false }]
        }
    }

    #[test]
    fn reads_the_shape_of_0_1_0() {
        let old = r#"{"folders":{"data":"/share/a/data","cache":"/share/a/cache","photos":[{"host":"/share/a/icloud","container":"/icloud"}]},"port":8500,"user":{"name":"photos","uid":1001,"gid":100}}"#;
        let c: Config = serde_json::from_str(old).unwrap();
        assert_eq!(c.network, Network::shared(8500, 8485));
        assert_eq!((c.folders.certificates.as_str(), c.folders.extra.len(), c.network.domain.as_str()), ("", 0, ""));
        let c: Config = serde_json::from_str(&old.replace("8500", "8485")).unwrap();
        assert_eq!((c.network.http_port, c.network.https_port), (8485, 8486));
        let back: Config = serde_json::from_value(serde_json::to_value(&c).unwrap()).unwrap();
        assert_eq!(back, c);
        let v = serde_json::to_value(cfg()).unwrap();
        assert!(v.get("port").is_none());
        assert_eq!(
            v["network"],
            json!({ "mode": "nas", "iface": "", "ip": "", "mac": "", "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": 8484, "nasHttpsPort": 8485, "domain": "" })
        );
        let extra: ExtraFolder = serde_json::from_value(json!({ "host": "/share/a", "container": "/mnt/a" })).unwrap();
        assert!(extra.read_only, "read-only unless said otherwise");
    }

    #[test]
    fn the_container_on_the_nas_address() {
        let mut c = cfg();
        c.network.nas_http_port = Some(9000);
        c.folders.certificates = "/share/Web/certs".into();
        c.folders.extra =
            vec![ExtraFolder { host: "/share/Public/scan-inbox".into(), container: "/mnt/scan-inbox".into(), read_only: false }];
        let body = create_body(&Make {
            config: &c,
            image: "ghcr.io/ctsite/icloud-vault@sha256:aa",
            token: "t0k",
            manager_url: "http://172.17.0.1:8080/IcloudVault/api/service/v1",
            network: None,
            limits: Some(&json!({ "Memory": 4_000_000_000u64, "NanoCpus": 0, "CpusetCpus": "" })),
        });
        let env: Vec<&str> = body["Env"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        for e in [
            "PUID=1001",
            "PGID=100",
            "ICV_BACKUP_ROOTS=/icloud:/icloud2",
            "ICV_HTTP_PORT=8484",
            "ICV_HTTPS_PORT=8485",
            "ICV_PUBLIC_HTTP_PORT=9000",
            "ICV_CERT_DIRS=/certs",
            "ICV_QPKG_TOKEN=t0k",
        ] {
            assert!(env.contains(&e), "{e} in {env:?}");
        }
        assert!(!env.iter().any(|e| e.starts_with("ICV_PUBLIC_HTTPS_PORT=")), "the same number on both sides");
        let hc = &body["HostConfig"];
        assert_eq!(hc["PortBindings"]["8484/tcp"][0]["HostPort"], "9000");
        assert_eq!(hc["PortBindings"]["8485/tcp"][0]["HostPort"], "8485", "HTTPS is published before it is on");
        assert!(hc.get("NetworkMode").is_none() && body.get("NetworkingConfig").is_none());
        assert_eq!(hc["RestartPolicy"]["Name"], "unless-stopped");
        assert_eq!(hc["Memory"], 4_000_000_000u64);
        assert!(hc.get("NanoCpus").is_none());
        let mounts = hc["Mounts"].as_array().unwrap();
        assert_eq!(mounts[3]["Target"], "/icloud2");
        assert_eq!((mounts[4]["Target"].as_str(), mounts[4]["ReadOnly"].as_bool()), (Some("/certs"), Some(true)));
        assert_eq!((mounts[5]["Source"].as_str(), mounts[5]["ReadOnly"].as_bool()), (Some("/share/Public/scan-inbox"), Some(false)));
        assert_eq!(body["StopTimeout"], 60);
        let inspect = json!({ "Config": { "Labels": body["Labels"], "Env": body["Env"] } });
        assert_eq!(config_of(&inspect), Some(c));
        assert_eq!(env_of(&inspect, "ICV_QPKG_TOKEN").as_deref(), Some("t0k"));
    }

    #[test]
    fn the_container_with_its_own_address() {
        let mut c = cfg();
        c.network = Network {
            mode: Mode::Own,
            iface: "bond0".into(),
            ip: "192.168.1.50".into(),
            mac: "02:42:5e:7a:21:0c".into(),
            http_port: 80,
            https_port: 443,
            nas_http_port: None,
            nas_https_port: None,
            domain: String::new(),
        };
        let make = |c: &Config, net: &str| {
            create_body(&Make {
                config: c,
                image: "i",
                token: "t",
                manager_url: "http://192.168.1.20:8080/x",
                network: Some(net),
                limits: None,
            })
        };
        let body = make(&c, "qnet-static-bond0-icv");
        assert_eq!(body["HostConfig"]["NetworkMode"], "qnet-static-bond0-icv");
        assert!(body["HostConfig"].get("PortBindings").is_none(), "nothing is mapped");
        let ep = &body["NetworkingConfig"]["EndpointsConfig"]["qnet-static-bond0-icv"];
        assert_eq!(ep, &json!({ "IPAMConfig": { "IPv4Address": "192.168.1.50" }, "MacAddress": "02:42:5e:7a:21:0c" }));
        let env: Vec<&str> = body["Env"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert!(env.contains(&"ICV_HTTP_PORT=80") && env.contains(&"ICV_HTTPS_PORT=443"));
        assert!(!env.iter().any(|e| e.starts_with("ICV_PUBLIC_") || e.starts_with("ICV_CERT_DIRS=")));
        c.network.ip = String::new();
        let body = make(&c, "qnet-dhcp-bond0-icv");
        assert_eq!(body["NetworkingConfig"]["EndpointsConfig"]["qnet-dhcp-bond0-icv"], json!({ "MacAddress": "02:42:5e:7a:21:0c" }));
    }

    #[test]
    fn only_a_loopback_address_is_a_publish_address() {
        let take = |v: &str| loopback_address(Some(v.to_string()));
        for (v, want) in [("127.0.0.1", "127.0.0.1"), ("127.8.9.10", "127.8.9.10"), ("::1", "::1"), ("0:0:0:0:0:0:0:1", "::1")] {
            assert_eq!(take(v).as_deref(), Some(want), "{v}");
        }
        for v in [
            "",
            "0.0.0.0",
            "::",
            "10.0.0.1",
            "192.168.1.20",
            "128.0.0.1",
            "::ffff:127.0.0.1",
            "localhost",
            "127.1",
            " 127.0.0.1",
            "127.0.0.1:8080",
            "[::1]",
            "127.0.0.1/8",
        ] {
            assert_eq!(take(v), None, "{v:?}");
        }
        assert_eq!(loopback_address(None), None);
    }

    #[test]
    fn a_publish_address_binds_every_port_to_it() {
        let mut c = cfg();
        c.network.nas_http_port = Some(9000);
        let make = |c: &Config, network: Option<&str>, address: Option<&str>| {
            create_body_on(&Make { config: c, image: "i", token: "t", manager_url: "u", network, limits: None }, address)
        };
        let body = make(&c, None, Some("127.0.0.1"));
        let bindings = body["HostConfig"]["PortBindings"].as_object().unwrap();
        assert_eq!(bindings.len(), 2);
        assert_eq!(bindings["8484/tcp"], json!([{ "HostIp": "127.0.0.1", "HostPort": "9000" }]));
        assert_eq!(bindings["8485/tcp"], json!([{ "HostIp": "127.0.0.1", "HostPort": "8485" }]));
        assert_eq!(make(&c, None, Some("::1"))["HostConfig"]["PortBindings"]["8484/tcp"][0]["HostIp"], "::1");
        // Without it, every address, as before.
        let body = make(&c, None, None);
        assert_eq!(body["HostConfig"]["PortBindings"]["8484/tcp"], json!([{ "HostPort": "9000" }]));
        assert_eq!(body["HostConfig"]["PortBindings"]["8485/tcp"], json!([{ "HostPort": "8485" }]));
        assert_eq!(body, create_body(&Make { config: &c, image: "i", token: "t", manager_url: "u", network: None, limits: None }));
        // An own address maps nothing.
        c.network.mode = Mode::Own;
        c.network.iface = "bond0".into();
        assert!(make(&c, Some("qnet-dhcp-bond0-icv"), Some("127.0.0.1"))["HostConfig"].get("PortBindings").is_none());
    }

    #[test]
    fn the_host_name_follows_the_domain_name() {
        assert_eq!(hostname_for(""), "icloud-vault");
        assert_eq!(hostname_for("photos.example.com"), "photos.example.com");
        let long = format!("{}.example.com", "a".repeat(52));
        assert_eq!(long.len(), 64);
        assert_eq!(hostname_for(&long), long);
        let longer = format!("{}.example.com", "a".repeat(53));
        assert_eq!(hostname_for(&longer), "icloud-vault", "Linux takes 64 characters at most");
        assert_eq!(hostname_for("not a name"), "icloud-vault");

        let make = |c: &Config, network: Option<&str>| {
            create_body(&Make { config: c, image: "i", token: "t", manager_url: "u", network, limits: None })
        };
        let mut c = cfg();
        assert_eq!(make(&c, None)["Hostname"], "icloud-vault", "with the NAS's address too");
        c.network.domain = "photos.example.com".into();
        let body = make(&c, None);
        assert_eq!(body["Hostname"], "photos.example.com");
        let label: Config = serde_json::from_str(body["Labels"][LABEL_CONFIG].as_str().unwrap()).unwrap();
        assert_eq!(label.network.domain, "photos.example.com", "the label keeps the name it was made with");
        c.network.mode = Mode::Own;
        c.network.iface = "bond0".into();
        assert_eq!(make(&c, Some("qnet-dhcp-bond0-icv"))["Hostname"], "photos.example.com");
    }

    #[test]
    fn a_domain_name_is_no_change() {
        let a = cfg();
        let mut b = cfg();
        b.network.domain = "photos.example.com".into();
        assert!(a.changes(&b).is_empty(), "saved at once, never applied");
    }

    #[test]
    fn photo_mounts() {
        assert!(photo_mount_ok("/icloud"));
        assert!(photo_mount_ok("/icloud2"));
        assert!(photo_mount_ok("/icloud99"));
        for bad in ["/icloud1", "/icloud100", "/icloud02", "/data", "/icloud/x", "/icloudx", "/photos", "/photos2"] {
            assert!(!photo_mount_ok(bad), "{bad}");
        }
    }

    #[test]
    fn changes_are_named() {
        let a = cfg();
        let mut b = cfg();
        b.network.nas_http_port = Some(8500);
        assert_eq!(a.changes(&b), ["ports"]);
        b.user.name = "anna".into();
        b.folders.cache = "/share/Container/c".into();
        b.folders.certificates = "/share/Web/certs".into();
        assert_eq!(a.changes(&b), ["ports", "folders", "certificates", "user"]);
        let mut c = cfg();
        c.network.mac = "02:42:00:00:00:01".into();
        assert!(a.changes(&c).is_empty(), "a MAC address kept for later is no change");
        c.network.mode = Mode::Own;
        c.network.iface = "bond0".into();
        assert_eq!(a.changes(&c), ["network"], "the same ports are used without a mapping");
    }

    fn own() -> Network {
        Network {
            mode: Mode::Own,
            iface: "bond0".into(),
            ip: "192.168.1.50".into(),
            mac: String::new(),
            http_port: 80,
            https_port: 443,
            nas_http_port: Some(1),
            nas_https_port: Some(2),
            domain: String::new(),
        }
    }

    fn net_problems(n: Network, current: Option<&Network>) -> (Network, Fields) {
        let mut n = n;
        let mut p = Fields::new();
        network_problems(&mut n, &Fake, current, &mut p);
        (n, p)
    }

    #[test]
    fn network_rules() {
        let (n, p) = net_problems(own(), None);
        assert!(p.is_empty(), "{p:?}");
        assert_eq!((n.nas_http_port, n.nas_https_port), (None, None), "no mapping with an own address");

        let (_, p) = net_problems(Network { ip: "192.168.1.30".into(), ..own() }, None);
        assert_eq!(p["network.ip"].english(), "The container homebridge already uses this address. Choose another one.");
        let (_, p) = net_problems(Network { ip: "192.168.1.40".into(), ..own() }, None);
        assert_eq!(
            p["network.ip"].english(),
            "A device is using this address right now (MAC address a4:83:e7:12:9c:01). Choose another one."
        );
        let held = Network { ip: "192.168.1.40".into(), ..own() };
        assert!(net_problems(held.clone(), Some(&held)).1.is_empty(), "the address the container has already");
        let (_, p) = net_problems(Network { iface: "eth9".into(), ..own() }, None);
        assert_eq!(p["network.iface"].args["network"], "eth9");
        assert!(net_problems(Network { ip: String::new(), ..own() }, None).1.is_empty(), "DHCP");
        let (_, p) = net_problems(Network { https_port: 80, ..own() }, None);
        assert_eq!(p["network.httpsPort"].key, "The website and HTTPS can't use the same port.");

        let shared = Network::shared(8484, 8485);
        let (_, p) = net_problems(Network { nas_http_port: Some(8080), nas_https_port: Some(443), ..shared.clone() }, None);
        assert_eq!(p["network.nasHttpPort"].key, "QTS's own pages use this port. Choose another one.");
        assert_eq!(p["network.nasHttpsPort"].key, "The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.");
        let (_, p) = net_problems(Network { nas_http_port: Some(9000), nas_https_port: Some(9000), ..shared }, None);
        assert_eq!(p["network.nasHttpsPort"].key, "The website and HTTPS can't use the same port on the NAS.");
    }

    #[test]
    fn ports_for_the_nas_address() {
        assert_eq!(free_pair(&Fake, SHARED_PORTS), (8485, 8486), "8484 is taken");
        assert_eq!(nas_ports_for(&Fake, 80, 443), (8485, 8486));
        assert_eq!(nas_ports_for(&Fake, 9000, 9443), (9000, 9443));
        assert_eq!(nas_ports_for(&Fake, 8600, 9443), (8485, 8486));
    }

    #[test]
    fn mac_addresses_are_kept() {
        assert_eq!(mac_for(&Fake, "02-42-5E-7A-21-0C", None), "02:42:5e:7a:21:0c");
        assert_eq!(mac_for(&Fake, "", Some("02:42:11:22:33:44".into())), "02:42:11:22:33:44");
        assert_ne!(mac_for(&Fake, "", Some("02:42:00:00:00:30".into())), "02:42:00:00:00:30", "another container has it");
    }
}
