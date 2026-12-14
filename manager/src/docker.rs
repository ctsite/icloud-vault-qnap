//! The Docker Engine API over its Unix socket, at a versioned path (1.44, as the service's own client).
//!
//! The service's container lives on Container Station's `system-docker` (`/var/run/system-docker.sock`), which
//! Container Station's list does not show, so it cannot be removed there by mistake. Container Station's own daemon
//! (`/var/run/docker.sock`) is only read, to see which ports, addresses and MAC addresses its containers use: the two
//! daemons do not share the address book of their `qnet` networks.

use crate::http::{self, Body, Head};
use crate::util::enc;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::Duration;

pub const API_PREFIX: &str = "/v1.44";
const DEFAULT_SOCK: &str = "/var/run/system-docker.sock";
const DEFAULT_CS_SOCK: &str = "/var/run/docker.sock";
/// The most of an answer that is read into memory.
const MAX_BODY: usize = 64 * 1024 * 1024;
const CALL_TIME: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq)]
pub enum DockerError {
    /// The socket is missing or nobody listens: Container Station is not running.
    Unavailable(String),
    /// Docker answered with an error status.
    Api { status: u16, message: String },
    /// The connection broke or the answer made no sense.
    Broken(String),
}

impl DockerError {
    /// The technical detail in English (what Docker said, or what went wrong with the connection).
    pub fn detail(&self) -> String {
        match self {
            DockerError::Unavailable(e) => format!("cannot connect to Docker: {e}"),
            DockerError::Api { message, .. } => message.clone(),
            DockerError::Broken(e) => format!("connection to Docker: {e}"),
        }
    }

    pub fn is_not_found(&self) -> bool {
        matches!(self, DockerError::Api { status: 404, .. })
    }
}

impl std::fmt::Display for DockerError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.detail())
    }
}

pub type Result<T> = std::result::Result<T, DockerError>;

#[derive(Clone)]
pub struct Docker {
    sock: PathBuf,
}

/// A container in the list (`GET /containers/json`).
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    pub id: String,
    pub name: String,
    pub state: String,
    pub labels: serde_json::Map<String, Value>,
    /// Host ports it publishes.
    pub ports: Vec<u16>,
    /// The networks it is on.
    pub endpoints: Vec<Endpoint>,
}

/// A container's place on one network.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Endpoint {
    pub network: String,
    /// The address it is set to have (a fixed address), or empty.
    pub configured: String,
    /// The address it has now, or empty.
    pub address: String,
    /// Its MAC address, in lower case, or empty.
    pub mac: String,
}

/// The host ports of a `PortBindings` object (`{"8484/tcp": [{"HostPort": "8484"}]}`).
pub fn bound_ports(bindings: &Value) -> Vec<u16> {
    let Some(m) = bindings.as_object() else { return Vec::new() };
    m.values().flat_map(|v| v.as_array().cloned().unwrap_or_default()).filter_map(|b| b["HostPort"].as_str()?.parse().ok()).collect()
}

/// The endpoints of a `Networks` object (of a list entry's or an inspection's `NetworkSettings`).
pub fn endpoints(networks: &Value) -> Vec<Endpoint> {
    let Some(m) = networks.as_object() else { return Vec::new() };
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    m.iter()
        .map(|(name, ep)| Endpoint {
            network: name.clone(),
            configured: s(&ep["IPAMConfig"]["IPv4Address"]),
            address: s(&ep["IPAddress"]),
            mac: s(&ep["MacAddress"]).to_ascii_lowercase(),
        })
        .collect()
}

impl Listed {
    pub fn label(&self, k: &str) -> Option<&str> {
        self.labels.get(k).and_then(Value::as_str)
    }
}

fn sock_from_env(var: &str, default: &str) -> Option<PathBuf> {
    match std::env::var_os(var) {
        Some(v) if v.is_empty() => None,
        Some(v) => Some(PathBuf::from(v)),
        None => Some(PathBuf::from(default)),
    }
}

impl Docker {
    /// `system-docker`, or `ICVQ_DOCKER_SOCK`.
    pub fn from_env() -> Self {
        Docker { sock: sock_from_env("ICVQ_DOCKER_SOCK", DEFAULT_SOCK).unwrap_or_else(|| PathBuf::from(DEFAULT_SOCK)) }
    }

    /// Container Station's own daemon (`ICVQ_CS_DOCKER_SOCK`; empty: none), when it is another one.
    pub fn container_station() -> Option<Self> {
        let main = Docker::from_env().sock;
        sock_from_env("ICVQ_CS_DOCKER_SOCK", DEFAULT_CS_SOCK).filter(|s| *s != main).map(|sock| Docker { sock })
    }

    fn connect(&self, timeout: Duration) -> Result<UnixStream> {
        let s = UnixStream::connect(&self.sock).map_err(|e| DockerError::Unavailable(e.to_string()))?;
        s.set_read_timeout(Some(timeout)).map_err(|e| DockerError::Broken(e.to_string()))?;
        s.set_write_timeout(Some(CALL_TIME)).map_err(|e| DockerError::Broken(e.to_string()))?;
        Ok(s)
    }

    /// Sends a request and returns the head and the body reader. Error statuses are returned, not turned into errors.
    pub fn send(&self, method: &str, path: &str, body: Option<&Value>, timeout: Duration) -> Result<(Head, Body<BufReader<UnixStream>>)> {
        let mut s = self.connect(timeout)?;
        let payload = body.map(|b| serde_json::to_vec(b).unwrap_or_default());
        let headers: &[(&str, &str)] = if payload.is_some() { &[("Content-Type", "application/json")] } else { &[] };
        let req = http::request(method, &format!("{API_PREFIX}{path}"), "docker", headers, payload.as_deref(), false);
        s.write_all(&req).map_err(|e| DockerError::Broken(e.to_string()))?;
        let mut r = BufReader::new(s);
        let head = http::read_head(&mut r).map_err(|e| DockerError::Broken(e.to_string()))?;
        let body = Body::new(&head, r);
        Ok((head, body))
    }

    /// A call whose answer is read whole: JSON when there is any, `Null` for an empty body.
    pub fn call_with(&self, method: &str, path: &str, body: Option<&Value>, timeout: Duration) -> Result<Value> {
        let (head, body) = self.send(method, path, body, timeout)?;
        let bytes = body.read_all(MAX_BODY).map_err(|e| DockerError::Broken(e.to_string()))?;
        if head.status >= 400 {
            return Err(api_error(head.status, &bytes));
        }
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&bytes).map_err(|e| DockerError::Broken(format!("invalid JSON: {e}")))
    }

    pub fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Value> {
        self.call_with(method, path, body, CALL_TIME)
    }

    pub fn get(&self, path: &str) -> Result<Value> {
        self.call("GET", path, None)
    }

    /// `GET`, with 404 as `None`.
    pub fn get_opt(&self, path: &str) -> Result<Option<Value>> {
        match self.get(path) {
            Ok(v) => Ok(Some(v)),
            Err(e) if e.is_not_found() => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub fn version(&self) -> Result<Value> {
        self.call_with("GET", "/version", None, Duration::from_secs(5))
    }

    pub fn info(&self) -> Result<Value> {
        self.get("/info")
    }

    pub fn list(&self) -> Result<Vec<Listed>> {
        let v = self.get("/containers/json?all=1")?;
        Ok(v.as_array().map(|a| a.iter().filter_map(listed).collect()).unwrap_or_default())
    }

    /// The container whose name is exactly `name` (Docker's own lookup also matches id prefixes).
    pub fn find(&self, name: &str) -> Result<Option<Listed>> {
        Ok(self.list()?.into_iter().find(|c| c.name == name))
    }

    pub fn inspect(&self, id: &str) -> Result<Option<Value>> {
        self.get_opt(&format!("/containers/{}/json", enc(id)))
    }

    pub fn inspect_image(&self, image: &str) -> Result<Option<Value>> {
        self.get_opt(&format!("/images/{}/json", enc(image)))
    }

    /// The images, as `GET /images/json` lists them (`Id`, `RepoTags`, `RepoDigests`, `Labels`).
    pub fn images(&self) -> Result<Vec<Value>> {
        Ok(self.get("/images/json")?.as_array().cloned().unwrap_or_default())
    }

    /// The ids of the images containers use, stopped ones too.
    pub fn used_images(&self) -> Result<HashSet<String>> {
        let v = self.get("/containers/json?all=1")?;
        Ok(v.as_array().into_iter().flatten().filter_map(|c| c["ImageID"].as_str()).map(str::to_string).collect())
    }

    /// Removes an image by its id, or one of its names, never forced. Docker refuses one a container uses (a stopped
    /// one too), and by its id one with more than one tag or with names in more than one repository; by one of
    /// several names only the name goes. One that is gone already is fine.
    pub fn remove_image(&self, name: &str) -> Result<()> {
        match self.call("DELETE", &format!("/images/{}", enc(name)), None) {
            Err(e) if e.is_not_found() => Ok(()),
            r => r.map(drop),
        }
    }

    pub fn network(&self, name: &str) -> Result<Option<Value>> {
        self.get_opt(&format!("/networks/{}", enc(name)))
    }

    pub fn networks(&self) -> Result<Vec<Value>> {
        Ok(self.get("/networks")?.as_array().cloned().unwrap_or_default())
    }

    pub fn create_network(&self, body: &Value) -> Result<String> {
        let v = self.call("POST", "/networks/create", Some(body))?;
        Ok(v["Id"].as_str().unwrap_or("").to_string())
    }

    pub fn create(&self, name: &str, body: &Value) -> Result<String> {
        let v = self.call("POST", &format!("/containers/create?name={}", enc(name)), Some(body))?;
        v["Id"].as_str().map(str::to_string).ok_or_else(|| DockerError::Broken("no id in the answer".into()))
    }

    /// Starts a container. On a `qnet` network with DHCP the answer comes once the router has given an address.
    pub fn start(&self, id: &str) -> Result<()> {
        match self.call_with("POST", &format!("/containers/{}/start", enc(id)), None, Duration::from_secs(180)) {
            Err(DockerError::Api { status: 304, .. }) => Ok(()),
            r => r.map(drop),
        }
    }

    /// Stops a container, giving it `grace` seconds before Docker kills it.
    pub fn stop(&self, id: &str, grace: u32) -> Result<()> {
        let path = format!("/containers/{}/stop?t={grace}", enc(id));
        match self.call_with("POST", &path, None, Duration::from_secs(u64::from(grace) + 30)) {
            Err(DockerError::Api { status: 304, .. }) => Ok(()),
            r => r.map(drop),
        }
    }

    pub fn restart(&self, id: &str, grace: u32) -> Result<()> {
        let path = format!("/containers/{}/restart?t={grace}", enc(id));
        self.call_with("POST", &path, None, Duration::from_secs(u64::from(grace) + 120)).map(drop)
    }

    pub fn set_restart(&self, id: &str, name: &str) -> Result<()> {
        let body = json!({ "RestartPolicy": { "Name": name, "MaximumRetryCount": 0 } });
        self.call("POST", &format!("/containers/{}/update", enc(id)), Some(&body)).map(drop)
    }

    pub fn rename(&self, id: &str, to: &str) -> Result<()> {
        self.call("POST", &format!("/containers/{}/rename?name={}", enc(id), enc(to)), None).map(drop)
    }

    /// Removes a container (stopping it if needed). Bind-mounted folders are never touched.
    pub fn remove(&self, id: &str) -> Result<()> {
        match self.call("DELETE", &format!("/containers/{}?force=1", enc(id)), None) {
            Err(e) if e.is_not_found() => Ok(()),
            r => r.map(drop),
        }
    }

    /// Pulls `repository` at `reference` (a tag, or `sha256:…`), calling `progress` with every JSON message of the
    /// stream. A failure reported inside the stream (Docker answers 200 and then sends `{"error": …}`) is an error.
    pub fn pull(&self, repository: &str, reference: &str, mut progress: impl FnMut(&Value)) -> Result<()> {
        let path = format!("/images/create?fromImage={}&tag={}", enc(repository), enc(reference));
        let (head, body) = self.send("POST", &path, None, Duration::from_secs(600))?;
        if head.status >= 400 {
            let bytes = body.read_all(1 << 20).unwrap_or_default();
            return Err(api_error(head.status, &bytes));
        }
        let mut r = BufReader::new(body);
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = r.read_until(b'\n', &mut line).map_err(|e| DockerError::Broken(e.to_string()))?;
            if n == 0 {
                return Ok(());
            }
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
            if let Some(err) = v.get("error").and_then(Value::as_str) {
                let msg = v["errorDetail"]["message"].as_str().unwrap_or(err);
                return Err(DockerError::Api { status: 500, message: msg.trim().to_string() });
            }
            progress(&v);
        }
    }

    /// A container's output with time stamps, already demultiplexed: the last `tail` lines, or all with `None`, at
    /// most `limit` bytes.
    pub fn logs(&self, id: &str, tail: Option<usize>, limit: usize) -> Result<Vec<u8>> {
        let tail = tail.map(|n| n.to_string()).unwrap_or_else(|| "all".into());
        let path = format!("/containers/{}/logs?stdout=1&stderr=1&timestamps=1&tail={tail}", enc(id));
        let (head, body) = self.send("GET", &path, None, CALL_TIME)?;
        let bytes = body.read_all(limit).map_err(|e| DockerError::Broken(e.to_string()))?;
        if head.status >= 400 {
            return Err(api_error(head.status, &bytes));
        }
        let tty = self.inspect(id).ok().flatten().is_some_and(|i| i["Config"]["Tty"].as_bool() == Some(true));
        Ok(demux(&bytes, tty))
    }

    /// One stats sample with the previous one filled in (takes about a second).
    pub fn stats(&self, id: &str) -> Result<Value> {
        self.call_with("GET", &format!("/containers/{}/stats?stream=0", enc(id)), None, Duration::from_secs(15))
    }
}

fn listed(v: &Value) -> Option<Listed> {
    let name = v["Names"].as_array()?.iter().filter_map(Value::as_str).find_map(|n| n.strip_prefix('/')).filter(|n| !n.contains('/'))?;
    let ports =
        v["Ports"].as_array().map(|a| a.iter().filter_map(|p| p["PublicPort"].as_u64()).map(|p| p as u16).collect()).unwrap_or_default();
    Some(Listed {
        id: v["Id"].as_str()?.to_string(),
        name: name.to_string(),
        state: v["State"].as_str().unwrap_or("").to_string(),
        labels: v["Labels"].as_object().cloned().unwrap_or_default(),
        ports,
        endpoints: endpoints(&v["NetworkSettings"]["Networks"]),
    })
}

fn api_error(status: u16, body: &[u8]) -> DockerError {
    let message = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v["message"].as_str().map(str::to_string))
        .unwrap_or_else(|| String::from_utf8_lossy(body).trim().chars().take(500).collect());
    DockerError::Api { status, message: message.trim().to_string() }
}

/// Docker's log stream: raw when the container has a TTY, else frames of `[stream, 0, 0, 0, size (4 bytes, big
/// endian)]` followed by `size` bytes. Something that does not look like a frame is taken as raw text from there on.
pub fn demux(raw: &[u8], tty: bool) -> Vec<u8> {
    if tty {
        return raw.to_vec();
    }
    let mut out = Vec::with_capacity(raw.len());
    let mut rest = raw;
    while !rest.is_empty() {
        if rest.len() < 8 || rest[0] > 2 || rest[1..4] != [0, 0, 0] {
            out.extend_from_slice(rest);
            break;
        }
        let size = u32::from_be_bytes([rest[4], rest[5], rest[6], rest[7]]) as usize;
        let end = (8 + size).min(rest.len());
        out.extend_from_slice(&rest[8..end]);
        rest = &rest[end..];
    }
    out
}

/// CPU share (percent of one CPU times the number of CPUs, as `docker stats` shows it) and memory use and limit
/// from a stats sample.
pub fn stats_summary(s: &Value) -> (Option<f64>, Option<u64>, Option<u64>) {
    let cpu = (|| {
        let total = s["cpu_stats"]["cpu_usage"]["total_usage"].as_f64()?;
        let pre_total = s["precpu_stats"]["cpu_usage"]["total_usage"].as_f64()?;
        let sys = s["cpu_stats"]["system_cpu_usage"].as_f64()?;
        let pre_sys = s["precpu_stats"]["system_cpu_usage"].as_f64()?;
        let cpus = s["cpu_stats"]["online_cpus"]
            .as_f64()
            .or_else(|| s["cpu_stats"]["cpu_usage"]["percpu_usage"].as_array().map(|a| a.len() as f64))
            .filter(|n| *n > 0.0)
            .unwrap_or(1.0);
        let (d_cpu, d_sys) = (total - pre_total, sys - pre_sys);
        if d_sys <= 0.0 || d_cpu < 0.0 {
            return Some(0.0);
        }
        Some((d_cpu / d_sys * cpus * 1000.0).round() / 10.0)
    })();
    let m = &s["memory_stats"];
    let mem = m["usage"].as_u64().map(|usage| {
        let cache = ["inactive_file", "total_inactive_file"].iter().find_map(|k| m["stats"][*k].as_u64()).unwrap_or(0);
        usage.saturating_sub(cache)
    });
    let limit = m["limit"].as_u64();
    (cpu, mem, limit)
}

/// The size of a pull: bytes of the layers so far and in all, from the stream's messages.
#[derive(Debug, Default, Clone)]
pub struct PullProgress {
    layers: Vec<(String, u64, u64, bool)>,
}

impl PullProgress {
    pub fn feed(&mut self, msg: &Value) {
        let Some(id) = msg["id"].as_str().filter(|id| !id.is_empty()) else { return };
        let status = msg["status"].as_str().unwrap_or("");
        if status.starts_with("Pulling from") {
            return;
        }
        let idx = match self.layers.iter().position(|l| l.0 == id) {
            Some(i) => i,
            None => {
                self.layers.push((id.to_string(), 0, 0, false));
                self.layers.len() - 1
            }
        };
        let l = &mut self.layers[idx];
        let detail = &msg["progressDetail"];
        match status {
            "Downloading" => {
                if let Some(t) = detail["total"].as_u64().filter(|t| *t > 0) {
                    l.2 = t;
                }
                if let Some(c) = detail["current"].as_u64() {
                    l.1 = c.min(l.2.max(c));
                }
            }
            "Verifying Checksum" | "Download complete" | "Extracting" | "Pull complete" | "Already exists" => {
                l.1 = l.2;
                l.3 = true;
            }
            _ => {}
        }
    }

    /// (bytes so far, bytes in all as known now).
    pub fn bytes(&self) -> (u64, u64) {
        (self.layers.iter().map(|l| l.1).sum(), self.layers.iter().map(|l| l.2).sum())
    }

    /// 0–100 when anything is known.
    pub fn percent(&self) -> Option<u8> {
        if self.layers.is_empty() {
            return None;
        }
        let (done, total) = self.bytes();
        let all_done = self.layers.iter().all(|l| l.3);
        if all_done {
            return Some(100);
        }
        (total > 0).then(|| ((done as f64 / total as f64) * 100.0).floor().clamp(0.0, 99.0) as u8)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(stream: u8, text: &str) -> Vec<u8> {
        let mut f = vec![stream, 0, 0, 0];
        f.extend_from_slice(&(text.len() as u32).to_be_bytes());
        f.extend_from_slice(text.as_bytes());
        f
    }

    #[test]
    fn demultiplexes_frames() {
        let mut raw = frame(1, "2026-11-12T11:20:00.123Z out\n");
        raw.extend(frame(2, "2026-11-12T11:20:01.5Z err\n"));
        assert_eq!(demux(&raw, false), b"2026-11-12T11:20:00.123Z out\n2026-11-12T11:20:01.5Z err\n");
        assert_eq!(demux(b"\x01\x00\x00\x00\x00\x00\x00\x02hi", true), b"\x01\x00\x00\x00\x00\x00\x00\x02hi".to_vec());
        assert_eq!(demux(b"no frames here\n", false), b"no frames here\n");
    }

    #[test]
    fn summarises_stats() {
        let s = json!({
            "cpu_stats": { "cpu_usage": { "total_usage": 2_000_000u64 }, "system_cpu_usage": 100_000_000u64, "online_cpus": 4 },
            "precpu_stats": { "cpu_usage": { "total_usage": 1_000_000u64 }, "system_cpu_usage": 50_000_000u64 },
            "memory_stats": { "usage": 200_000_000u64, "limit": 8_000_000_000u64, "stats": { "inactive_file": 14_000_000u64 } }
        });
        assert_eq!(stats_summary(&s), (Some(8.0), Some(186_000_000), Some(8_000_000_000)));
        assert_eq!(stats_summary(&json!({})), (None, None, None));
    }

    #[test]
    fn counts_the_bytes_of_a_pull() {
        let mut p = PullProgress::default();
        p.feed(&json!({ "status": "Pulling from ctsite/icloud-vault", "id": "1.0.0" }));
        p.feed(&json!({ "status": "Pulling fs layer", "id": "a" }));
        p.feed(&json!({ "status": "Downloading", "id": "a", "progressDetail": { "current": 50, "total": 100 } }));
        p.feed(&json!({ "status": "Downloading", "id": "b", "progressDetail": { "current": 0, "total": 300 } }));
        assert_eq!(p.bytes(), (50, 400));
        assert_eq!(p.percent(), Some(12));
        p.feed(&json!({ "status": "Pull complete", "id": "a" }));
        p.feed(&json!({ "status": "Pull complete", "id": "b" }));
        assert_eq!(p.bytes(), (400, 400));
        assert_eq!(p.percent(), Some(100));
    }

    #[test]
    fn lists_names_and_ports() {
        let v = json!({ "Id": "abc", "Names": ["/icloud-vault"], "State": "running", "Labels": { "icloud-vault-qnap.managed": "1" },
            "Ports": [{ "PrivatePort": 8484, "PublicPort": 8484, "Type": "tcp" }, { "PrivatePort": 8485, "Type": "tcp" }] });
        let l = listed(&v).unwrap();
        assert_eq!(l.name, "icloud-vault");
        assert_eq!(l.ports, vec![8484]);
        assert_eq!(l.label("icloud-vault-qnap.managed"), Some("1"));
        assert!(l.endpoints.is_empty());
        let v = json!({ "Id": "def", "Names": ["/homebridge"], "NetworkSettings": { "Networks": { "qnet-static-bond0-a1b2c3": {
            "IPAMConfig": { "IPv4Address": "192.168.1.30" }, "IPAddress": "", "MacAddress": "02:42:5E:7A:21:0C" } } } });
        let e = &listed(&v).unwrap().endpoints[0];
        assert_eq!((e.configured.as_str(), e.address.as_str(), e.mac.as_str()), ("192.168.1.30", "", "02:42:5e:7a:21:0c"));
    }

    #[test]
    fn error_messages_come_from_docker() {
        assert_eq!(
            api_error(404, br#"{"message":"No such container: x"}"#),
            DockerError::Api { status: 404, message: "No such container: x".into() }
        );
        assert_eq!(api_error(500, b"plain text").detail(), "plain text");
    }
}
