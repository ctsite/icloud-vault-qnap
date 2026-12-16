//! Stand-ins for everything around the manager, and a way to run it as QTS's web server does.
//!
//! - `FakeDocker`: the Docker Engine API on a Unix socket, with containers whose health check passes, never passes,
//!   runs out of memory or exits, as the image they run says, `qnet` networks whose containers get a fixed
//!   address or one from a router (after a moment, or never), and pulled images, one id per reference they were
//!   pulled by, with other names a test gives them, removed as Docker 27 removes them.
//! - `qnetwork-tool`: a script that prints one virtual switch and answers ARP probes for the devices a test puts on
//!   the network.
//! - `FakeQts`: QTS's `authLogin.cgi` (sid `admin` is an administrator, `user` is not).
//! - `FakeGithub`: GitHub's releases, the downloads and a container registry's manifests, over plain HTTP on
//!   loopback (the manager reaches them with curl; debug builds only allow that).
//! - `Env`: a scratch host (`/share`, `/etc`, `/proc`), the manager's data folder, and the program run as a CGI.

#![allow(dead_code)]

use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// ---------------------------------------------------------------------------------------------------------------
// A tiny HTTP server

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
    pub fn query(&self, name: &str) -> Option<String> {
        self.query.split('&').filter_map(|p| p.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| decode(v))
    }
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
}

pub fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn json(status: u16, v: Value) -> Self {
        Response { status, headers: vec![("Content-Type".into(), "application/json".into())], body: v.to_string().into_bytes() }
    }
    pub fn bytes(status: u16, b: Vec<u8>) -> Self {
        Response { status, headers: Vec::new(), body: b }
    }
}

fn read_request<R: Read>(stream: R) -> Option<Request> {
    let mut r = BufReader::new(stream);
    let mut line = String::new();
    r.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let mut headers = Vec::new();
    loop {
        let mut h = String::new();
        r.read_line(&mut h).ok()?;
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }
    let len: usize = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).ok()?;
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target, String::new()),
    };
    Some(Request { method, path, query, headers, body })
}

fn write_response<W: Write>(mut w: W, res: Response) {
    let reason = match res.status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        304 => "Not Modified",
        404 => "Not Found",
        _ => "Status",
    };
    let mut head = format!("HTTP/1.1 {} {reason}\r\nConnection: close\r\nContent-Length: {}\r\n", res.status, res.body.len());
    for (k, v) in &res.headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = w.write_all(head.as_bytes());
    let _ = w.write_all(&res.body);
    let _ = w.flush();
}

// ---------------------------------------------------------------------------------------------------------------
// Docker

/// What a started container of an image does.
#[derive(Clone, Debug)]
pub enum Health {
    /// Passes its health check after this long.
    Healthy(Duration),
    /// Never passes.
    Never,
    /// Killed for memory after this long.
    Oom(Duration),
    /// Exits with this code after this long.
    Exit(i64, Duration),
}

#[derive(Clone, Debug)]
pub struct Image {
    pub version: String,
    pub health: Health,
    /// The database's schema version the version leaves in `/data` when it starts.
    pub schema: Option<u32>,
    /// Writes `/data/setup-code` when it starts.
    pub setup_code: bool,
    /// Exits with 1 when it is published on this port of the NAS.
    pub fails_on_port: Option<u16>,
    pub logs: Vec<String>,
}

impl Image {
    pub fn good(version: &str) -> Self {
        Image {
            version: version.into(),
            health: Health::Healthy(Duration::from_millis(150)),
            schema: None,
            setup_code: false,
            fails_on_port: None,
            logs: vec![
                format!("2026-11-24T02:16:12Z  INFO icloud_vault::serve: Vault for iCloud {version} started"),
                "2026-11-24T02:16:13Z  WARN icloud_vault::sync: slow answer".into(),
                "2026-11-24T02:16:14Z ERROR icloud_vault::sync: it broke".into(),
                "first-run setup code: 7KQ2-RM9X-HN3S".into(),
            ],
        }
    }
    pub fn health(mut self, h: Health) -> Self {
        self.health = h;
        self
    }
    pub fn schema(mut self, s: u32) -> Self {
        self.schema = Some(s);
        self
    }
}

#[derive(Clone, Debug)]
struct Ctr {
    id: String,
    name: String,
    image: String,
    body: Value,
    restart: String,
    running: bool,
    status: String,
    exit_code: i64,
    oom: bool,
    started: Option<Instant>,
    started_at: String,
    restart_count: i64,
    /// The address it has on its `qnet` network while it runs.
    address: String,
}

impl Ctr {
    fn network(&self) -> Option<String> {
        self.body["HostConfig"]["NetworkMode"].as_str().filter(|n| !n.is_empty() && *n != "bridge" && *n != "default").map(str::to_string)
    }
    fn host_ports(&self) -> Vec<u16> {
        self.body["HostConfig"]["PortBindings"]
            .as_object()
            .map(|m| m.values().filter_map(|v| v[0]["HostPort"].as_str()?.parse::<u16>().ok()).collect())
            .unwrap_or_default()
    }
    fn endpoint(&self) -> Value {
        let Some(net) = self.network() else { return json!({}) };
        let ep = &self.body["NetworkingConfig"]["EndpointsConfig"][&net];
        let mut m = serde_json::Map::new();
        m.insert(
            net,
            json!({ "IPAMConfig": ep.get("IPAMConfig").cloned().unwrap_or(Value::Null), "IPAddress": if self.running { self.address.clone() } else { String::new() },
                    "MacAddress": ep["MacAddress"].as_str().unwrap_or("") }),
        );
        Value::Object(m)
    }
}

/// A request the manager sent to Docker: the method, the path without the API version, the query, the name the
/// container it names had then (by id or name; `None` when it names none or one that is not there) and the body.
#[derive(Clone, Debug)]
pub struct Call {
    pub method: String,
    pub path: String,
    pub query: String,
    pub container: Option<String>,
    pub body: Value,
}

#[derive(Default)]
struct DockerState {
    /// Every request, in order.
    calls: Vec<Call>,
    ctrs: Vec<Ctr>,
    /// Images the registry has (by reference).
    registry: HashMap<String, Image>,
    /// Images pulled, by the reference each was pulled by (its id comes from it).
    local: HashMap<String, Image>,
    /// Other names of images in `local` (name → the reference the image is kept under), and the references whose own
    /// name went while other names were left: Docker keeps an image until its last name goes.
    aliases: HashMap<String, String>,
    unnamed: HashSet<String>,
    pull_error: Option<String>,
    creates: Vec<Value>,
    pulls: Vec<String>,
    next: usize,
    host_root: PathBuf,
    /// Containers on Container Station's own daemon that publish ports (name, port).
    other: Vec<(String, u16)>,
    /// A port something takes between the check and the start.
    taken_on_start: Option<u16>,
    networks: Vec<Value>,
    /// Containers on Container Station's own daemon with an address (name, fixed address, MAC address), stopped.
    other_addresses: Vec<(String, String, String)>,
    /// How long the router takes to give an address; `None`: it never does.
    dhcp: Option<Duration>,
    next_lease: u8,
}

pub struct FakeDocker {
    pub sock: PathBuf,
    state: Arc<Mutex<DockerState>>,
}

fn now_rfc3339() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.123456789Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// Whether Docker removes an image with these names by its id, unforced: one tag at most, all in one repository.
fn single_reference(names: &[String]) -> bool {
    let repo = |n: &String| match n.split_once('@') {
        Some((r, _)) => r.to_string(),
        None => n.rsplit_once(':').map_or(n.as_str(), |(r, _)| r).to_string(),
    };
    names.iter().filter(|n| !n.contains('@')).count() <= 1 && names.iter().map(repo).collect::<HashSet<_>>().len() <= 1
}

/// The id of the image a reference names: its own for every reference.
pub fn image_id(reference: &str) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut h = DefaultHasher::new();
    reference.hash(&mut h);
    format!("sha256:{:064x}", h.finish())
}

/// A SQLite header with `user_version`.
pub fn fake_db(path: &Path, user_version: u32) {
    let mut head = vec![0u8; 4096];
    head[0..16].copy_from_slice(b"SQLite format 3\0");
    head[16..18].copy_from_slice(&4096u16.to_be_bytes());
    head[60..64].copy_from_slice(&user_version.to_be_bytes());
    std::fs::write(path, head).unwrap();
}

pub fn schema_of(path: &Path) -> Option<u32> {
    let b = std::fs::read(path).ok()?;
    Some(u32::from_be_bytes([b[60], b[61], b[62], b[63]]))
}

impl DockerState {
    fn find(&self, key: &str) -> Option<usize> {
        self.ctrs.iter().position(|c| c.id == key || c.name == key || (key.len() >= 12 && c.id.starts_with(key)))
    }

    /// The reference an image is kept under, from any of its names or its id.
    fn image_ref(&self, name: &str) -> Option<String> {
        if let Some(r) = self.aliases.get(name) {
            return Some(r.clone());
        }
        self.local.keys().find(|r| (**r == name && !self.unnamed.contains(*r)) || image_id(r) == name).cloned()
    }

    /// An image's names: the reference it is kept under (unless that name went) and its other names, sorted.
    fn image_names(&self, reference: &str) -> Vec<String> {
        let mut v: Vec<String> = self.aliases.iter().filter(|(_, r)| *r == reference).map(|(n, _)| n.clone()).collect();
        if !self.unnamed.contains(reference) {
            v.push(reference.to_string());
        }
        v.sort();
        v
    }

    fn image_of(&self, c: &Ctr) -> Image {
        self.local.get(&c.image).cloned().unwrap_or_else(|| Image::good("0.0.0"))
    }

    /// The data folder of a container as this process reaches it.
    fn data_dir(&self, c: &Ctr) -> Option<PathBuf> {
        let m = c.body["HostConfig"]["Mounts"].as_array()?.iter().find(|m| m["Target"] == "/data")?;
        Some(PathBuf::from(format!("{}{}", self.host_root.display(), m["Source"].as_str()?)))
    }

    fn start(&mut self, i: usize) -> Result<(), String> {
        let c = self.ctrs[i].clone();
        let image = self.image_of(&c);
        if let Some(data) = self.data_dir(&c) {
            if let Some(s) = image.schema {
                let _ = std::fs::remove_file(data.join("icloud-vault.db-wal"));
                fake_db(&data.join("icloud-vault.db"), s);
            }
            if image.setup_code {
                let _ = std::fs::write(data.join("setup-code"), "7KQ2-RM9X-HN3S\n");
            }
        }
        let c = &mut self.ctrs[i];
        c.running = true;
        c.status = "running".into();
        c.exit_code = 0;
        c.oom = false;
        c.started = Some(Instant::now());
        c.started_at = now_rfc3339();
        Ok(())
    }

    /// Moves a running container along as its image says.
    fn advance(&mut self, i: usize) {
        let image = self.image_of(&self.ctrs[i]);
        let c = &mut self.ctrs[i];
        let Some(started) = c.started.filter(|_| c.running) else { return };
        let port_fail = image.fails_on_port.is_some_and(|p| c.host_ports().contains(&p));
        let el = started.elapsed();
        let end = match image.health {
            _ if port_fail => Some((1, false)),
            Health::Oom(d) if el >= d => Some((137, true)),
            Health::Exit(code, d) if el >= d => Some((code, false)),
            _ => None,
        };
        if let Some((code, oom)) = end {
            c.running = false;
            c.status = "exited".into();
            c.exit_code = code;
            c.oom = oom;
        }
    }

    fn inspect(&mut self, i: usize) -> Value {
        self.advance(i);
        let c = self.ctrs[i].clone();
        let image = self.image_of(&c);
        let health = if !c.running {
            Value::Null
        } else {
            let el = c.started.map(|s| s.elapsed()).unwrap_or_default();
            let status = match image.health {
                Health::Healthy(d) if el >= d => "healthy",
                _ => "starting",
            };
            json!({ "Status": status })
        };
        let mut labels = c.body["Labels"].as_object().cloned().unwrap_or_default();
        labels.insert("org.opencontainers.image.version".into(), json!(image.version));
        let mut host = c.body["HostConfig"].clone();
        host["RestartPolicy"] = json!({ "Name": c.restart, "MaximumRetryCount": 0 });
        json!({
            "Id": c.id,
            "Name": format!("/{}", c.name),
            "Image": image_id(&c.image),
            // Docker names a container without a host name after its id.
            "Config": { "Image": c.image, "Env": c.body["Env"], "Labels": labels, "Tty": false,
                        "Hostname": c.body["Hostname"].as_str().map(str::to_string).unwrap_or_else(|| c.id.chars().take(12).collect()) },
            "HostConfig": host,
            "NetworkSettings": { "Networks": c.endpoint() },
            "RestartCount": c.restart_count,
            "State": {
                "Status": c.status, "Running": c.running, "Restarting": false, "OOMKilled": c.oom, "ExitCode": c.exit_code,
                "StartedAt": if c.started_at.is_empty() { "0001-01-01T00:00:00Z".to_string() } else { c.started_at.clone() },
                "FinishedAt": "0001-01-01T00:00:00Z", "Health": health,
            },
        })
    }

    fn listed(&mut self, i: usize) -> Value {
        self.advance(i);
        let c = &self.ctrs[i];
        let ports: Vec<Value> = c.body["HostConfig"]["PortBindings"]
            .as_object()
            .map(|m| {
                m.values()
                    .filter_map(|v| v[0]["HostPort"].as_str()?.parse::<u16>().ok())
                    .map(|p| json!({ "PublicPort": p, "Type": "tcp" }))
                    .collect()
            })
            .unwrap_or_default();
        let ports = if c.running { ports } else { Vec::new() };
        json!({ "Id": c.id, "Names": [format!("/{}", c.name)], "ImageID": image_id(&c.image), "State": c.status,
                "Labels": c.body["Labels"], "Ports": ports, "NetworkSettings": { "Networks": c.endpoint() } })
    }
}

fn frame(text: &str) -> Vec<u8> {
    let mut f = vec![1u8, 0, 0, 0];
    f.extend_from_slice(&(text.len() as u32).to_be_bytes());
    f.extend_from_slice(text.as_bytes());
    f
}

fn docker_answer(st: &Mutex<DockerState>, req: &Request) -> Response {
    let mut s = st.lock().unwrap();
    let path = req.path.strip_prefix("/v1.44").unwrap_or(&req.path).to_string();
    let p: Vec<&str> = path.trim_matches('/').split('/').collect();
    let container = match p.as_slice() {
        ["containers", id, ..] if !matches!(*id, "json" | "create") => s.find(id).map(|i| s.ctrs[i].name.clone()),
        _ => None,
    };
    s.calls.push(Call { method: req.method.clone(), path: path.clone(), query: req.query.clone(), container, body: req.json() });
    let not_found = |what: &str| Response::json(404, json!({ "message": format!("No such container: {what}") }));
    match (req.method.as_str(), p.as_slice()) {
        ("GET", ["version"]) => Response::json(200, json!({ "Version": "27.1.2-fake", "ApiVersion": "1.46" })),
        ("GET", ["info"]) => Response::json(200, json!({ "DockerRootDir": "/" })),
        ("GET", ["networks"]) => Response::json(200, json!(s.networks)),
        ("GET", ["networks", name]) => match s.networks.iter().find(|n| n["Name"] == *name) {
            Some(n) => Response::json(200, n.clone()),
            None => Response::json(404, json!({ "message": format!("network {name} not found") })),
        },
        ("POST", ["networks", "create"]) => {
            let body = req.json();
            let name = body["Name"].as_str().unwrap_or("").to_string();
            if s.networks.iter().any(|n| n["Name"] == name.as_str()) {
                return Response::json(409, json!({ "message": format!("network with name {name} already exists") }));
            }
            if body["Driver"] == "qnet" && body["Options"]["iface"].is_null() {
                return Response::json(500, json!({ "message": "qnet: the iface option is required" }));
            }
            s.networks.push(body);
            Response::json(201, json!({ "Id": format!("net{}", s.networks.len()) }))
        }
        ("GET", ["containers", "json"]) => {
            let n = s.ctrs.len();
            let mut list: Vec<Value> = (0..n).map(|i| s.listed(i)).collect();
            for (name, port) in s.other.clone() {
                list.push(json!({ "Id": format!("other-{name}"), "Names": [format!("/{name}")], "State": "running", "Labels": {}, "Ports": [{ "PublicPort": port }] }));
            }
            for (name, ip, mac) in s.other_addresses.clone() {
                list.push(json!({ "Id": format!("other-{name}"), "Names": [format!("/{name}")], "State": "exited", "Labels": {}, "Ports": [],
                    "NetworkSettings": { "Networks": { "qnet-static-bond0-a1b2c3": { "IPAMConfig": { "IPv4Address": ip }, "IPAddress": "", "MacAddress": mac } } } }));
            }
            Response::json(200, json!(list))
        }
        ("POST", ["containers", "create"]) => {
            let name = req.query("name").unwrap_or_default();
            if s.find(&name).is_some() {
                return Response::json(409, json!({ "message": format!("Conflict. The container name \"/{name}\" is already in use") }));
            }
            let body = req.json();
            let image = body["Image"].as_str().unwrap_or("").to_string();
            if !s.local.contains_key(&image) {
                return Response::json(404, json!({ "message": format!("No such image: {image}") }));
            }
            if let Some(net) = body["HostConfig"]["NetworkMode"].as_str().filter(|n| *n != "bridge" && *n != "default")
                && !s.networks.iter().any(|n| n["Name"] == net)
            {
                return Response::json(404, json!({ "message": format!("network {net} not found") }));
            }
            s.next += 1;
            let id = format!("{:064x}", 0xc0ffee000u64 + s.next as u64);
            s.creates.push(body.clone());
            let restart = body["HostConfig"]["RestartPolicy"]["Name"].as_str().unwrap_or("no").to_string();
            s.ctrs.push(Ctr {
                id: id.clone(),
                name,
                image,
                body,
                restart,
                running: false,
                status: "created".into(),
                exit_code: 0,
                oom: false,
                started: None,
                started_at: String::new(),
                restart_count: 0,
                address: String::new(),
            });
            Response::json(201, json!({ "Id": id }))
        }
        ("GET", ["containers", id, "json"]) => match s.find(id) {
            Some(i) => {
                let v = s.inspect(i);
                Response::json(200, v)
            }
            None => not_found(id),
        },
        ("POST", ["containers", id, action]) => {
            let Some(i) = s.find(id) else { return not_found(id) };
            match *action {
                "start" => {
                    let c = s.ctrs[i].clone();
                    for p in c.host_ports() {
                        if s.other.iter().any(|(_, op)| *op == p) || s.taken_on_start == Some(p) {
                            return Response::json(
                                500,
                                json!({ "message": format!("driver failed programming external connectivity on endpoint icloud-vault: Bind for 0.0.0.0:{p} failed: port is already allocated") }),
                            );
                        }
                    }
                    if let Some(net) = c.network() {
                        let fixed = c.body["NetworkingConfig"]["EndpointsConfig"][&net]["IPAMConfig"]["IPv4Address"]
                            .as_str()
                            .unwrap_or("")
                            .to_string();
                        let address = if fixed.is_empty() {
                            // The router answers after a while, or never; the lock is not held meanwhile.
                            let wait = s.dhcp;
                            drop(s);
                            match wait {
                                Some(d) => std::thread::sleep(d),
                                None => {
                                    std::thread::sleep(Duration::from_secs(5));
                                    return Response::json(500, json!({ "message": "qnet: timed out waiting for a DHCP lease" }));
                                }
                            }
                            s = st.lock().unwrap();
                            s.next_lease += 1;
                            format!("192.168.1.{}", 100 + s.next_lease)
                        } else {
                            if s.ctrs.iter().any(|o| o.id != c.id && o.running && o.network() == Some(net.clone()) && o.address == fixed) {
                                return Response::json(500, json!({ "message": format!("Address already in use: {fixed}") }));
                            }
                            fixed
                        };
                        let Some(i) = s.find(id) else { return not_found(id) };
                        s.ctrs[i].address = address;
                        s.start(i).unwrap();
                        return Response::bytes(204, Vec::new());
                    }
                    s.start(i).unwrap();
                    Response::bytes(204, Vec::new())
                }
                "stop" => {
                    let c = &mut s.ctrs[i];
                    c.running = false;
                    c.status = "exited".into();
                    c.exit_code = 0;
                    Response::bytes(204, Vec::new())
                }
                "restart" => {
                    s.start(i).unwrap();
                    Response::bytes(204, Vec::new())
                }
                "update" => {
                    s.ctrs[i].restart = req.json()["RestartPolicy"]["Name"].as_str().unwrap_or("no").to_string();
                    Response::json(200, json!({ "Warnings": [] }))
                }
                "rename" => {
                    let to = req.query("name").unwrap_or_default();
                    if s.find(&to).is_some_and(|j| j != i) {
                        return Response::json(409, json!({ "message": "name in use" }));
                    }
                    s.ctrs[i].name = to;
                    Response::bytes(204, Vec::new())
                }
                _ => not_found(id),
            }
        }
        ("DELETE", ["containers", id]) => match s.find(id) {
            Some(i) => {
                s.ctrs.remove(i);
                Response::bytes(204, Vec::new())
            }
            None => not_found(id),
        },
        ("GET", ["containers", id, "logs"]) => {
            let Some(i) = s.find(id) else { return not_found(id) };
            let image = s.image_of(&s.ctrs[i].clone());
            let mut out = Vec::new();
            for l in &image.logs {
                out.extend(frame(&format!("2026-11-24T02:16:12.000000001Z {l}\n")));
            }
            Response::bytes(200, out)
        }
        ("GET", ["containers", id, "stats"]) => match s.find(id) {
            Some(_) => Response::json(
                200,
                json!({
                    "cpu_stats": { "cpu_usage": { "total_usage": 2_000_000u64 }, "system_cpu_usage": 100_000_000u64, "online_cpus": 4 },
                    "precpu_stats": { "cpu_usage": { "total_usage": 1_000_000u64 }, "system_cpu_usage": 50_000_000u64 },
                    "memory_stats": { "usage": 200_000_000u64, "limit": 8_000_000_000u64, "stats": { "inactive_file": 14_000_000u64 } }
                }),
            ),
            None => not_found(id),
        },
        ("POST", ["images", "create"]) => {
            let repo = req.query("fromImage").unwrap_or_default();
            let tag = req.query("tag").unwrap_or_default();
            let image = if tag.starts_with("sha256:") { format!("{repo}@{tag}") } else { format!("{repo}:{tag}") };
            s.pulls.push(image.clone());
            if let Some(e) = s.pull_error.clone() {
                return Response::bytes(200, format!("{}\n", json!({ "error": e, "errorDetail": { "message": e } })).into_bytes());
            }
            match s.registry.get(&image).cloned() {
                Some(img) => {
                    s.local.insert(image.clone(), img);
                    s.unnamed.remove(&image);
                    let lines = [
                        json!({ "status": format!("Pulling from {repo}"), "id": tag }),
                        json!({ "status": "Pulling fs layer", "id": "l1" }),
                        json!({ "status": "Downloading", "id": "l1", "progressDetail": { "current": 1_000_000, "total": 2_000_000 } }),
                        json!({ "status": "Download complete", "id": "l1" }),
                        json!({ "status": "Pull complete", "id": "l1" }),
                        json!({ "status": "Status: Downloaded newer image" }),
                    ];
                    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
                    Response::bytes(200, text.into_bytes())
                }
                None => Response::bytes(
                    200,
                    format!("{}\n", json!({ "error": "manifest unknown", "errorDetail": { "message": "manifest unknown" } })).into_bytes(),
                ),
            }
        }
        ("GET", ["images", name, "json"]) => {
            let name = decode(name);
            match s.image_ref(&name) {
                Some(r) => Response::json(200, json!({ "Id": image_id(&r), "Size": 230_000_000u64 })),
                None => Response::json(404, json!({ "message": "No such image" })),
            }
        }
        ("GET", ["images", "json"]) => {
            let list: Vec<Value> = s
                .local
                .iter()
                .map(|(r, img)| {
                    let (digests, tags): (Vec<String>, Vec<String>) = s.image_names(r).into_iter().partition(|n| n.contains('@'));
                    json!({ "Id": image_id(r), "RepoTags": tags, "RepoDigests": digests,
                            "Labels": { "org.opencontainers.image.version": img.version } })
                })
                .collect();
            Response::json(200, json!(list))
        }
        // As Docker 27 does it, unforced: by its id, an image goes with all its names, unless a container uses it or it
        // is not a single reference (more than one tag, or names in more than one repository); by one of several names,
        // only the name goes; by its last name, the image goes unless a container uses it.
        ("DELETE", ["images", name]) => {
            let name = decode(name);
            let Some(reference) = s.image_ref(&name) else {
                return Response::json(404, json!({ "message": format!("No such image: {name}") }));
            };
            let names = s.image_names(&reference);
            let id = image_id(&reference);
            let by_id = name == id;
            if by_id || names.len() == 1 {
                if let Some(c) = s.ctrs.iter().find(|c| c.image == reference || names.contains(&c.image)) {
                    let state = if c.running { "running" } else { "stopped" };
                    let message = format!(
                        "conflict: unable to delete {name} (must be forced) - image is being used by {state} container {}",
                        &c.id[..12]
                    );
                    return Response::json(409, json!({ "message": message }));
                }
                if by_id && !single_reference(&names) {
                    let message = format!(
                        "conflict: unable to delete {} (must be forced) - image is referenced in multiple repositories",
                        &id[7..19]
                    );
                    return Response::json(409, json!({ "message": message }));
                }
                s.local.remove(&reference);
                s.aliases.retain(|_, r| *r != reference);
                s.unnamed.remove(&reference);
                let mut done: Vec<Value> = names.iter().map(|n| json!({ "Untagged": n })).collect();
                done.push(json!({ "Deleted": id }));
                return Response::json(200, json!(done));
            }
            if s.aliases.remove(&name).is_none() {
                s.unnamed.insert(reference);
            }
            Response::json(200, json!([{ "Untagged": name }]))
        }
        _ => Response::json(404, json!({ "message": format!("page not found: {} {}", req.method, req.path) })),
    }
}

impl FakeDocker {
    pub fn start(dir: &Path, host_root: &Path) -> Self {
        let sock = dir.join("d.sock");
        let _ = std::fs::remove_file(&sock);
        let listener = UnixListener::bind(&sock).expect("a socket");
        let bridge =
            json!({ "Name": "bridge", "Driver": "bridge", "IPAM": { "Config": [{ "Subnet": "172.29.0.0/16", "Gateway": "172.29.0.1" }] } });
        let state = Arc::new(Mutex::new(DockerState {
            host_root: host_root.to_path_buf(),
            networks: vec![bridge],
            dhcp: Some(Duration::from_millis(300)),
            ..Default::default()
        }));
        let st = state.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let st = st.clone();
                std::thread::spawn(move || {
                    let Some(req) = read_request(&stream) else { return };
                    let res = docker_answer(&st, &req);
                    write_response(&stream, res);
                });
            }
        });
        FakeDocker { sock, state }
    }

    /// An image the registry has.
    pub fn offer(&self, reference: &str, image: Image) {
        self.state.lock().unwrap().registry.insert(reference.into(), image);
    }
    /// Changes what an image does, pulled or not.
    pub fn behave(&self, reference: &str, image: Image) {
        let mut s = self.state.lock().unwrap();
        s.registry.insert(reference.into(), image.clone());
        if s.local.contains_key(reference) {
            s.local.insert(reference.into(), image);
        }
    }
    pub fn take_on_start(&self, port: u16) {
        self.state.lock().unwrap().taken_on_start = Some(port);
    }
    pub fn pull_error(&self, e: Option<&str>) {
        self.state.lock().unwrap().pull_error = e.map(str::to_string);
    }
    /// Another container (on Container Station's daemon) publishes `port`.
    pub fn other_container(&self, name: &str, port: u16) {
        self.state.lock().unwrap().other.push((name.into(), port));
    }
    /// A stopped container on Container Station's daemon is set to have `ip` with `mac`.
    pub fn other_address(&self, name: &str, ip: &str, mac: &str) {
        self.state.lock().unwrap().other_addresses.push((name.into(), ip.into(), mac.into()));
    }
    /// How long the router takes to give an address (`None`: it never does).
    pub fn dhcp(&self, after: Option<Duration>) {
        self.state.lock().unwrap().dhcp = after;
    }
    /// A network that is there already.
    pub fn add_network(&self, network: Value) {
        self.state.lock().unwrap().networks.push(network);
    }
    pub fn networks(&self) -> Vec<Value> {
        self.state.lock().unwrap().networks.clone()
    }
    /// The address the container `name` has now.
    pub fn address_of(&self, name: &str) -> String {
        let s = self.state.lock().unwrap();
        s.ctrs.iter().find(|c| c.name == name).map(|c| if c.running { c.address.clone() } else { String::new() }).unwrap_or_default()
    }
    /// Gives the running container `name` another address, as a router may.
    pub fn move_address(&self, name: &str, to: &str) {
        let mut s = self.state.lock().unwrap();
        let i = s.find(name).unwrap();
        s.ctrs[i].address = to.into();
    }
    /// Every request the manager sent, in order.
    pub fn calls(&self) -> Vec<Call> {
        self.state.lock().unwrap().calls.clone()
    }
    pub fn creates(&self) -> Vec<Value> {
        self.state.lock().unwrap().creates.clone()
    }
    pub fn pulls(&self) -> Vec<String> {
        self.state.lock().unwrap().pulls.clone()
    }
    /// The names of the images there are, sorted.
    pub fn images(&self) -> Vec<String> {
        let s = self.state.lock().unwrap();
        let mut v: Vec<String> = s.local.keys().flat_map(|r| s.image_names(r)).collect();
        v.sort();
        v
    }
    /// Another name for an image that is there: a tag, or the same image from the other registry.
    pub fn name_image(&self, reference: &str, name: &str) {
        let mut s = self.state.lock().unwrap();
        assert!(s.local.contains_key(reference), "no image {reference}");
        s.aliases.insert(name.into(), reference.into());
    }
    /// An image that is there already (as an earlier package or another program left it).
    pub fn put_image(&self, reference: &str, image: Image) {
        self.state.lock().unwrap().local.insert(reference.into(), image);
    }
    /// A stopped container of someone else's on `reference`, which must be there.
    pub fn stopped_container(&self, name: &str, reference: &str) {
        let mut s = self.state.lock().unwrap();
        s.next += 1;
        let id = format!("{:064x}", 0xbeef000u64 + s.next as u64);
        s.ctrs.push(Ctr {
            id,
            name: name.into(),
            image: reference.into(),
            body: json!({ "Image": reference, "Labels": {} }),
            restart: "no".into(),
            running: false,
            status: "exited".into(),
            exit_code: 0,
            oom: false,
            started: None,
            started_at: String::new(),
            restart_count: 0,
            address: String::new(),
        });
    }
    /// (name, image, running, restart policy) of every container.
    pub fn containers(&self) -> Vec<(String, String, bool, String)> {
        let mut s = self.state.lock().unwrap();
        let n = s.ctrs.len();
        (0..n)
            .map(|i| {
                s.advance(i);
                let c = &s.ctrs[i];
                (c.name.clone(), c.image.clone(), c.running, c.restart.clone())
            })
            .collect()
    }
    pub fn env_of(&self, name: &str) -> Vec<String> {
        let s = self.state.lock().unwrap();
        let c = s.ctrs.iter().find(|c| c.name == name).expect("the container");
        c.body["Env"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
    }
    /// Changes a label of a container (as an older package made it).
    pub fn set_label(&self, name: &str, key: &str, value: &str) {
        let mut s = self.state.lock().unwrap();
        let i = s.find(name).unwrap();
        s.ctrs[i].body["Labels"][key] = json!(value);
    }
    /// Puts a container there directly (as a crashed worker would leave it).
    pub fn rename(&self, from: &str, to: &str) {
        let mut s = self.state.lock().unwrap();
        let i = s.find(from).unwrap();
        s.ctrs[i].name = to.into();
    }
}

// ---------------------------------------------------------------------------------------------------------------
// QTS and GitHub

fn serve_tcp(handler: impl Fn(&Request) -> Response + Send + Sync + 'static) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    let count = Arc::new(AtomicUsize::new(0));
    let c = count.clone();
    let handler = Arc::new(handler);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let handler = handler.clone();
            let c = c.clone();
            std::thread::spawn(move || {
                let Some(req) = read_request(&stream) else { return };
                c.fetch_add(1, Ordering::SeqCst);
                write_response(&stream, handler(&req));
            });
        }
    });
    (addr, count)
}

pub struct FakeQts {
    pub addr: String,
}

impl FakeQts {
    pub fn start() -> Self {
        let (addr, _) = serve_tcp(|req| {
            let sid = req.query("sid").unwrap_or_default();
            let xml = match sid.as_str() {
                "admin" => {
                    "<QDocRoot><authPassed><![CDATA[1]]></authPassed><username><![CDATA[admin]]></username><isAdmin>1</isAdmin></QDocRoot>"
                }
                "user" => {
                    "<QDocRoot><authPassed><![CDATA[1]]></authPassed><username><![CDATA[anna]]></username><isAdmin>0</isAdmin></QDocRoot>"
                }
                _ => "<QDocRoot><authPassed><![CDATA[0]]></authPassed></QDocRoot>",
            };
            Response::bytes(200, xml.as_bytes().to_vec())
        });
        FakeQts { addr }
    }
}

#[derive(Default)]
pub struct GithubState {
    pub service: Value,
    pub package: Value,
    pub files: HashMap<String, Vec<u8>>,
    pub etag: Option<String>,
    pub limited: bool,
    pub down: bool,
}

pub struct FakeGithub {
    pub base: String,
    pub state: Arc<Mutex<GithubState>>,
    pub requests: Arc<AtomicUsize>,
}

impl FakeGithub {
    pub fn start() -> Self {
        let state = Arc::new(Mutex::new(GithubState { service: json!([]), package: json!([]), ..Default::default() }));
        let st = state.clone();
        let (addr, requests) = serve_tcp(move |req| {
            let s = st.lock().unwrap();
            if s.down {
                return Response::json(502, json!({}));
            }
            let releases = |v: &Value| {
                if s.limited {
                    let mut r = Response::json(403, json!({ "message": "API rate limit exceeded" }));
                    r.headers.push(("X-RateLimit-Remaining".into(), "0".into()));
                    r.headers.push(("X-RateLimit-Reset".into(), "4102444800".into()));
                    return r;
                }
                if let Some(tag) = &s.etag
                    && req.header("if-none-match") == Some(tag.as_str())
                {
                    return Response::bytes(304, Vec::new());
                }
                let mut r = Response::json(200, v.clone());
                if let Some(tag) = &s.etag {
                    r.headers.push(("ETag".into(), tag.clone()));
                }
                r
            };
            match req.path.as_str() {
                "/repos/ctsite/icloud-vault/releases" => releases(&s.service),
                "/repos/ctsite/icloud-vault-qnap/releases" => releases(&s.package),
                "/token" => Response::json(200, json!({ "token": "anonymous" })),
                p if p.starts_with("/v2/ctsite/icloud-vault/manifests/") => {
                    if req.header("authorization") != Some("Bearer anonymous") {
                        return Response::json(401, json!({}));
                    }
                    let reference = p.rsplit('/').next().unwrap();
                    if reference == "sha256:amd64" {
                        Response::json(
                            200,
                            json!({ "config": { "size": 1000 }, "layers": [{ "size": 80_000_000u64 }, { "size": 1_000_000u64 }] }),
                        )
                    } else {
                        Response::json(
                            200,
                            json!({ "manifests": [
                                { "digest": "sha256:arm", "platform": { "os": "linux", "architecture": "arm64" } },
                                { "digest": "sha256:amd64", "platform": { "os": "linux", "architecture": "amd64" } },
                            ] }),
                        )
                    }
                }
                p if p.starts_with("/dl/") => match s.files.get(&p[4..]) {
                    Some(b) => Response::bytes(200, b.clone()),
                    None => Response::json(404, json!({})),
                },
                _ => Response::json(404, json!({ "message": "Not Found" })),
            }
        });
        FakeGithub { base: format!("http://{addr}"), state, requests }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The environment

pub const DIGEST_A: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
pub const DIGEST_B: &str = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
pub const DIGEST_C: &str = "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
pub const REPO: &str = "ghcr.io/ctsite/icloud-vault";

static NEXT: AtomicUsize = AtomicUsize::new(0);

pub struct Env {
    pub dir: PathBuf,
    pub root: PathBuf,
    pub data: PathBuf,
    pub docker: FakeDocker,
    pub qts: FakeQts,
    pub github: FakeGithub,
    pub vars: Mutex<Vec<(String, String)>>,
}

pub fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_icloud-vault-manager"))
}

impl Env {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("icvq-it-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.join("host");
        for d in [
            "share/CACHEDEV1_DATA/Container",
            "share/CACHEDEV1_DATA/Photos/iCloud",
            "share/CACHEDEV1_DATA/.qpkg/IcloudVault",
            "etc/config",
            "proc/net",
        ] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        for name in ["Container", "Photos"] {
            std::os::unix::fs::symlink(format!("CACHEDEV1_DATA/{name}"), root.join(format!("share/{name}"))).unwrap();
        }
        std::fs::write(
            root.join("etc/passwd"),
            "admin:x:0:0:administrator:/share/homes/admin:/bin/sh\nguest:x:65534:65534:guest:/tmp:/bin/sh\nphotos:x:1001:100:,,,:/share/homes/photos:/bin/sh\n",
        )
        .unwrap();
        std::fs::write(root.join("etc/group"), "administrators:x:0:admin\neveryone:x:100:admin,photos\n").unwrap();
        std::fs::write(
            root.join("etc/config/uLinux.conf"),
            "[System]\nTime Zone = Asia/Taipei\nWeb Access Port = 8080\n[Stunnel]\nPort = 443\n",
        )
        .unwrap();
        let tcp = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 11111 1 0000000000000000 100 0 0 10 0\n\
   1: 00000000:2328 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 22222 1 0000000000000000 100 0 0 10 0\n";
        std::fs::write(root.join("proc/net/tcp"), tcp).unwrap();
        std::fs::write(root.join("proc/meminfo"), "MemTotal: 32000000 kB\nMemAvailable: 180000 kB\n").unwrap();
        // The NAS's own addresses: one on the home network, one on a second network, and loopback.
        std::fs::write(
            root.join("proc/net/fib_trie"),
            "Local:\n  +-- 0.0.0.0/0 3 0 4\n     |-- 10.0.0.2\n        /32 host LOCAL\n     |-- 127.0.0.1\n        /32 host LOCAL\n     |-- 192.168.1.20\n        /32 host LOCAL\n",
        )
        .unwrap();
        let data = dir.join("data");
        let docker = FakeDocker::start(&dir, &root);
        let qts = FakeQts::start();
        let github = FakeGithub::start();
        docker.offer(&format!("{REPO}:0.1.1"), Image { setup_code: true, ..Image::good("0.1.1").schema(4) });
        let installer = dir.join("installer.sh");
        let env = Env { dir, root, data, docker, qts, github, vars: Mutex::new(Vec::new()) };
        env.write_installer(&installer, 0, "", None);
        env.write_qnetwork_tool();
        env
    }

    /// The environment of the program (and of the workers it starts).
    pub fn vars(&self) -> Vec<(String, String)> {
        let mut v = vec![
            ("ICVQ_DATA".to_string(), self.data.display().to_string()),
            ("ICVQ_ROOT".into(), self.root.display().to_string()),
            ("ICVQ_DOCKER_SOCK".into(), self.docker.sock.display().to_string()),
            ("ICVQ_CS_DOCKER_SOCK".into(), String::new()),
            ("ICVQ_QTS_AUTH".into(), self.qts.addr.clone()),
            ("ICVQ_GITHUB_API".into(), self.github.base.clone()),
            ("ICVQ_GITHUB_DOWNLOADS".into(), format!("{}/dl/", self.github.base)),
            ("ICVQ_REGISTRY".into(), self.github.base.clone()),
            ("ICVQ_TEST_TICK_MS".into(), "50".into()),
            ("ICVQ_TEST_HEALTH_LIMIT".into(), "3".into()),
            ("ICVQ_TEST_STAYS_UP".into(), "3".into()),
            ("ICVQ_TEST_INSTALLER".into(), self.dir.join("installer.sh").display().to_string()),
            ("ICVQ_QNETWORK_TOOL".into(), self.dir.join("qnet/qnetwork-tool").display().to_string()),
            ("ICVQ_TEST_ADDRESS_LIMIT".into(), "2".into()),
            ("ICVQ_TEST_PROCEED_LIMIT".into(), "3".into()),
            ("ICVQ_HOSTNAME".into(), "NAS".into()),
            // No test asks the real DNS: the names are those of `dns()`.
            ("ICVQ_TEST_DNS".into(), self.dir.join("dns.json").display().to_string()),
        ];
        v.extend(self.vars.lock().unwrap().iter().cloned());
        v
    }

    pub fn set_var(&self, k: &str, v: &str) {
        let mut vars = self.vars.lock().unwrap();
        vars.retain(|(n, _)| n != k);
        vars.push((k.into(), v.into()));
    }

    /// The stand-in of QTS's installer: records the file, plays the new package's start (`resume`) as version
    /// `new_version`, and exits with `code` after printing `say`.
    pub fn write_installer(&self, path: &Path, code: i32, say: &str, new_version: Option<&str>) {
        let mut vars: Vec<String> = self.vars().iter().map(|(k, v)| format!("{k}='{v}'")).collect();
        if let Some(v) = new_version {
            vars.push(format!("ICVQ_TEST_VERSION='{v}'"));
        }
        let resume = match new_version {
            Some(_) => format!("env -i PATH=/usr/bin:/bin {} '{}' resume\n", vars.join(" "), bin().display()),
            None => String::new(),
        };
        let script =
            format!("#!/bin/sh\necho \"$1\" >> '{}'\n{resume}echo '{say}'\nexit {code}\n", self.dir.join("installed.txt").display());
        std::fs::write(path, script).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// The stand-in of Container Station's `qnetwork-tool`: one virtual switch (`vswitch.json`) and the devices that
    /// answer ARP probes (`arp/<address>` holds the MAC address); `arp-broken` makes the probe fail.
    fn write_qnetwork_tool(&self) {
        let dir = self.dir.join("qnet");
        std::fs::create_dir_all(dir.join("arp")).unwrap();
        let switches = json!({ "switches": [
            { "name": "docker0", "display_name": "Container network", "subnet": "10.0.0.0/24", "ipv4": "10.0.0.1/24" },
            { "name": "qvs0", "display_name": "Virtual Switch 1", "subnet": "192.168.1.0/24", "gateway": "192.168.1.1/24",
              "ipv4": "192.168.1.20/24", "default_gateway": true, "ifaces": [{ "name": "bond0", "display_name": "Adapter 1+2" }] },
        ] });
        std::fs::write(dir.join("vswitch.json"), switches.to_string()).unwrap();
        let d = dir.display();
        let script = format!(
            "#!/bin/sh\ncase \"$1\" in\n  vswitch) cat '{d}/vswitch.json' ;;\n  ethernet) echo '{{\"ifaces\":[]}}' ;;\n  arp)\n    [ -f '{d}/arp-broken' ] && exit 1\n    if [ -f '{d}/arp/'\"$5\" ]; then printf '{{\"machines\":[{{\"ip\":\"%s\",\"mac\":\"%s\"}}]}}' \"$5\" \"$(cat '{d}/arp/'\"$5\")\"; else printf '{{\"machines\":[]}}'; fi ;;\n  *) exit 2 ;;\nesac\n"
        );
        let tool = dir.join("qnetwork-tool");
        std::fs::write(&tool, script).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// What the NAS's resolver answers: names and their addresses, or `"slow"` for one that never answers in time.
    pub fn dns(&self, table: Value) {
        std::fs::write(self.dir.join("dns.json"), table.to_string()).unwrap();
    }

    /// A device on the home network answers at `ip`.
    pub fn lan_device(&self, ip: &str, mac: &str) {
        std::fs::write(self.dir.join(format!("qnet/arp/{ip}")), mac).unwrap();
    }

    /// The NAS cannot ask the network (or can again).
    pub fn arp_broken(&self, broken: bool) {
        let f = self.dir.join("qnet/arp-broken");
        if broken {
            std::fs::write(f, "").unwrap();
        } else {
            let _ = std::fs::remove_file(f);
        }
    }

    pub fn installer(&self, code: i32, say: &str, new_version: Option<&str>) {
        self.write_installer(&self.dir.join("installer.sh"), code, say, new_version);
    }

    /// Runs the program as the web server runs a CGI; returns the status, the headers and the body.
    pub fn cgi_full(&self, method: &str, path_info: &str, query: &str, body: &[u8], headers: &[(&str, &str)]) -> (u16, String, Vec<u8>) {
        let mut cmd = Command::new(bin());
        cmd.env_clear()
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("GATEWAY_INTERFACE", "CGI/1.1")
            .env("REQUEST_METHOD", method)
            .env("PATH_INFO", path_info)
            .env("QUERY_STRING", query)
            .env("CONTENT_LENGTH", body.len().to_string())
            .env("HTTP_HOST", "nas:8080")
            .env("REMOTE_ADDR", "192.168.1.20");
        for (k, v) in self.vars() {
            cmd.env(k, v);
        }
        for (k, v) in headers {
            cmd.env(format!("HTTP_{}", k.to_ascii_uppercase().replace('-', "_")), v);
        }
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        let mut child = cmd.spawn().unwrap();
        // The program may answer before it reads a body it refuses.
        let _ = child.stdin.take().unwrap().write_all(body);
        let out = child.wait_with_output().unwrap();
        let text = out.stdout;
        let split = text.windows(4).position(|w| w == b"\r\n\r\n").expect("a CGI head");
        let head = String::from_utf8_lossy(&text[..split]).to_string();
        let status: u16 = head.strip_prefix("Status: ").unwrap()[..3].parse().unwrap();
        (status, head, text[split + 4..].to_vec())
    }

    /// A request of the page, as an administrator.
    pub fn page(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        self.page_as("admin", method, path, body)
    }

    pub fn page_as(&self, sid: &str, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let (real, over) = match method {
            "PUT" | "DELETE" => ("POST", Some(method)),
            m => (m, None),
        };
        let body = body.map(|b| b.to_string().into_bytes()).unwrap_or_default();
        let cookie = format!("NAS_SID={sid}");
        let mut headers = vec![("cookie", cookie.as_str())];
        if real != "GET" {
            headers.push(("x-icv-request", "1"));
            headers.push(("origin", "http://nas:8080"));
        }
        if let Some(m) = over {
            headers.push(("x-icv-method", m));
        }
        let (status, _, body) = self.cgi_full(real, &format!("/v1{path}"), query, &body, &headers);
        (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }

    /// A request of the service, with `token`.
    pub fn service(&self, token: &str, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let body = body.map(|b| b.to_string().into_bytes()).unwrap_or_default();
        let auth = format!("Bearer {token}");
        let (status, _, body) =
            self.cgi_full(method, &format!("/service/v1{path}"), "", &body, &[("authorization", &auth), ("x-icloud-vault-protocol", "1")]);
        (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }

    /// Polls a job until it is final.
    pub fn wait_job(&self, id: &str) -> Value {
        let until = Instant::now() + Duration::from_secs(40);
        loop {
            let (status, v) = self.page("GET", &format!("/jobs/{id}"), None);
            assert_eq!(status, 200, "{v}");
            let s = v["data"]["status"].as_str().unwrap_or("").to_string();
            if s != "running" && s != "waiting" {
                return v["data"].clone();
            }
            assert!(Instant::now() < until, "the job did not end: {v}");
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// Waits until the job reads as `status`.
    pub fn wait_status(&self, id: &str, status: &str) -> Value {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let (_, v) = self.page("GET", &format!("/jobs/{id}"), None);
            if v["data"]["status"] == status {
                return v["data"].clone();
            }
            assert!(Instant::now() < until, "the job did not reach {status}: {v}");
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    pub fn config(&self) -> Value {
        json!({
            "folders": {
                "data": "/share/Container/icloud-vault/data",
                "cache": "/share/Container/icloud-vault/cache",
                "photos": [{ "host": "/share/Photos/iCloud", "container": "/icloud" }],
                "certificates": "",
                "extra": [],
            },
            "network": { "mode": "nas", "iface": "", "ip": "", "mac": "", "httpPort": 8484, "httpsPort": 8485, "nasHttpPort": 8484, "nasHttpsPort": 8485 },
            "user": { "name": "photos", "uid": 0, "gid": 0 },
        })
    }

    /// The default config with its own address on the stand-in's network: fixed `ip`, or DHCP with `""`.
    pub fn own_config(&self, ip: &str) -> Value {
        let mut c = self.config();
        c["network"] = json!({ "mode": "own", "iface": "bond0", "ip": ip, "mac": "", "httpPort": 80, "httpsPort": 443, "nasHttpPort": null, "nasHttpsPort": null });
        c
    }

    /// Where the data folder of the default config is, as this process reaches it.
    pub fn data_folder(&self) -> PathBuf {
        self.root.join("share/Container/icloud-vault/data")
    }

    /// Installs with the default config and waits for it.
    pub fn install(&self) -> Value {
        let (status, v) = self.page("POST", "/service", Some(json!({ "config": self.config() })));
        assert_eq!(status, 202, "{v}");
        let job = self.wait_job(v["data"]["jobId"].as_str().unwrap());
        assert_eq!(job["status"], "succeeded", "{job}");
        job
    }

    /// The token the service's container got.
    pub fn token(&self) -> String {
        self.docker.env_of("icloud-vault").iter().find_map(|e| e.strip_prefix("ICV_QPKG_TOKEN=").map(str::to_string)).unwrap()
    }

    /// GitHub offers the service's release `version` with image `digest`.
    pub fn release_service(&self, version: &str, digest: &str, requires: Option<&str>) {
        let mut body = format!("New things.\n\nImage: `{REPO}@{digest}`\n");
        if let Some(r) = requires {
            body.push_str(&format!("Requires package: {r}\n"));
        }
        self.github.state.lock().unwrap().service = json!([{
            "tag_name": format!("v{version}"), "draft": false, "prerelease": false, "published_at": "2026-11-20T08:00:00Z",
            "html_url": format!("https://github.com/ctsite/icloud-vault/releases/tag/v{version}"), "body": body,
        }]);
    }

    /// GitHub offers these releases of the service, in this order: (version, image digest, `Requires package:`). A
    /// version with a `-` is a preview.
    pub fn release_services(&self, releases: &[(&str, &str, Option<&str>)]) {
        let list: Vec<Value> = releases
            .iter()
            .map(|(version, digest, requires)| {
                let mut body = format!("New things.\n\nImage: `{REPO}@{digest}`\n");
                if let Some(r) = requires {
                    body.push_str(&format!("Requires package: {r}\n"));
                }
                json!({
                    "tag_name": format!("v{version}"), "draft": false, "prerelease": version.contains('-'),
                    "published_at": "2026-11-20T08:00:00Z",
                    "html_url": format!("https://github.com/ctsite/icloud-vault/releases/tag/v{version}"), "body": body,
                })
            })
            .collect();
        self.github.state.lock().unwrap().service = Value::Array(list);
    }

    /// GitHub offers the package's release `version` with the file `bytes`, published with `sha`.
    pub fn release_package(&self, version: &str, bytes: &[u8], sha: &str) {
        let file = format!("icloud-vault-qnap_{version}_x86_64.qpkg");
        let mut s = self.github.state.lock().unwrap();
        s.files.insert(file.clone(), bytes.to_vec());
        s.package = json!([{
            "tag_name": format!("v{version}"), "draft": false, "prerelease": false, "published_at": "2026-11-20T08:00:00Z",
            "html_url": format!("https://github.com/ctsite/icloud-vault-qnap/releases/tag/v{version}"), "body": "Fixes.",
            "assets": [{ "name": file, "size": bytes.len(), "digest": format!("sha256:{sha}"),
                         "browser_download_url": format!("{}/dl/{file}", self.github.base) }],
        }]);
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        // Workers may still be finishing; give them a moment, then clean up.
        std::thread::sleep(Duration::from_millis(200));
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn step_statuses(job: &Value) -> Vec<(String, String)> {
    job["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["key"].as_str().unwrap().to_string(), s["status"].as_str().unwrap().to_string()))
        .collect()
}

pub fn log_keys(job: &Value) -> Vec<String> {
    job["log"].as_array().unwrap().iter().filter_map(|e| e["msg"]["key"].as_str().map(str::to_string)).collect()
}
