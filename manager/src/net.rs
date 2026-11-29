//! The NAS's networks, for a container with an address of its own on the home network: the interfaces Container
//! Station's `qnetwork-tool` reports, IPv4 subnet maths, the `qnet` networks the container joins, the address checks,
//! where the service reaches this manager from inside its container, and the domain name the page opens the website
//! with (its rules, the container's host name, the DNS check).
//!
//! A container with its own address joins a `qnet` network on `system-docker`, bound to one interface of the NAS: one
//! that is there already for the same interface (and, for a fixed address, the same subnet), or one this package
//! creates (`qnet-static-<iface>-icv`, `qnet-dhcp-<iface>-icv`). Container Station's own daemon does not share the
//! address book of `system-docker`, so the checks look at the containers of both.

use crate::msg::Msg;
use crate::sys::{self, host};
use crate::util;
use serde::Serialize;
use serde_json::{Value, json};
use std::net::{Ipv4Addr, SocketAddr, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

/// The label of the networks this package creates.
pub const LABEL_CREATED: &str = "icloud-vault-qnap.created";

/// An interface of the NAS a container can have its own address on.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Interface {
    /// The interface `qnet` attaches to (`bond0`, `eth0`).
    pub iface: String,
    /// Its name in QTS (`Adapter 1+2`).
    pub name: String,
    /// The virtual switch it belongs to, by its name in QTS.
    pub switch_name: Option<String>,
    pub subnet: Option<String>,
    pub gateway: Option<String>,
    /// The NAS's own address on this network.
    pub nas_address: Option<String>,
    /// The addresses a device can have on the subnet, first and last.
    pub first: Option<String>,
    pub last: Option<String>,
    /// The NAS's default route goes through it.
    pub default: bool,
    /// Where the NAS itself is on that network (the virtual switch, or the interface): ARP probes go out there.
    #[serde(skip)]
    pub probe_on: String,
}

impl Interface {
    pub fn subnet(&self) -> Option<Subnet> {
        self.subnet.as_deref().and_then(Subnet::parse)
    }
}

/// An IPv4 subnet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Subnet {
    pub base: u32,
    pub prefix: u8,
}

fn mask(prefix: u8) -> u32 {
    if prefix == 0 { 0 } else { u32::MAX << (32 - u32::from(prefix)) }
}

impl Subnet {
    /// `192.168.1.0/24` (host bits are cleared: `192.168.1.7/24` is the same subnet).
    pub fn parse(s: &str) -> Option<Subnet> {
        let (addr, prefix) = s.trim().split_once('/')?;
        let addr: Ipv4Addr = addr.parse().ok()?;
        let prefix: u8 = prefix.parse().ok().filter(|p| *p <= 32)?;
        Some(Subnet { base: u32::from(addr) & mask(prefix), prefix })
    }

    pub fn contains(&self, ip: Ipv4Addr) -> bool {
        u32::from(ip) & mask(self.prefix) == self.base
    }

    pub fn network(&self) -> Ipv4Addr {
        Ipv4Addr::from(self.base)
    }

    pub fn broadcast(&self) -> Ipv4Addr {
        Ipv4Addr::from(self.base | !mask(self.prefix))
    }

    /// The first and last address a device can have (all of a /31 or /32).
    pub fn usable(&self) -> (Ipv4Addr, Ipv4Addr) {
        if self.prefix >= 31 {
            (self.network(), self.broadcast())
        } else {
            (Ipv4Addr::from(self.base + 1), Ipv4Addr::from(u32::from(self.broadcast()) - 1))
        }
    }
}

impl std::fmt::Display for Subnet {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{}/{}", self.network(), self.prefix)
    }
}

/// The address part of `192.168.1.20/24`.
fn address_of(v: &Value) -> Option<String> {
    let a = v.as_str()?.split('/').next()?.trim();
    a.parse::<Ipv4Addr>().ok().map(|a| a.to_string())
}

fn interface(iface: &str, name: &str, switch: Option<&str>, entry: &Value, probe_on: &str) -> Interface {
    let subnet = entry["subnet"].as_str().and_then(Subnet::parse).filter(|s| s.prefix > 0);
    let (first, last) = match subnet {
        Some(s) => {
            let (f, l) = s.usable();
            (Some(f.to_string()), Some(l.to_string()))
        }
        None => (None, None),
    };
    Interface {
        iface: iface.to_string(),
        name: name.to_string(),
        switch_name: switch.filter(|s| !s.is_empty()).map(str::to_string),
        subnet: subnet.map(|s| s.to_string()),
        gateway: address_of(&entry["gateway"]),
        nas_address: address_of(&entry["ipv4"]),
        first,
        last,
        default: entry["default_gateway"].as_bool().unwrap_or(false),
        probe_on: probe_on.to_string(),
    }
}

/// The interfaces of `qnetwork-tool vswitch list`: each physical interface of a virtual switch (a switch without
/// one, such as Container Station's own, is not on the home network).
pub fn from_switches(v: &Value) -> Vec<Interface> {
    let mut out = Vec::new();
    for sw in v["switches"].as_array().into_iter().flatten() {
        let switch = sw["name"].as_str().unwrap_or("");
        let switch_name = sw["display_name"].as_str().unwrap_or(switch);
        for i in sw["ifaces"].as_array().into_iter().flatten() {
            let Some(iface) = i["name"].as_str().filter(|n| !n.is_empty()) else { continue };
            let name = i["display_name"].as_str().filter(|n| !n.is_empty()).unwrap_or(iface);
            let probe_on = if switch.is_empty() { iface } else { switch };
            out.push(interface(iface, name, Some(switch_name), sw, probe_on));
        }
    }
    one_default(out)
}

/// The interfaces of `qnetwork-tool ethernet list`, on a NAS without virtual switches: those with an address.
pub fn from_ethernet(v: &Value) -> Vec<Interface> {
    let mut out = Vec::new();
    for i in v["ifaces"].as_array().into_iter().flatten() {
        let Some(iface) = i["name"].as_str().filter(|n| !n.is_empty()) else { continue };
        if address_of(&i["ipv4"]).is_none() {
            continue;
        }
        let name = i["display_name"].as_str().filter(|n| !n.is_empty()).unwrap_or(iface);
        let switch = i["switch_name"].as_str().unwrap_or("");
        let probe_on = if switch.is_empty() { iface } else { switch };
        out.push(interface(iface, name, i["switch_display_name"].as_str(), i, probe_on));
    }
    one_default(out)
}

/// Exactly one interface is the default: the first one marked, else the first one.
fn one_default(mut list: Vec<Interface>) -> Vec<Interface> {
    let mut seen = false;
    for i in list.iter_mut() {
        i.default = i.default && !seen;
        seen |= i.default;
    }
    if !seen && let Some(first) = list.first_mut() {
        first.default = true;
    }
    list
}

/// Container Station's `qnetwork-tool` (`ICVQ_QNETWORK_TOOL` in the tests).
fn tool() -> Option<PathBuf> {
    if let Some(p) = util::test_env("ICVQ_QNETWORK_TOOL") {
        return Some(PathBuf::from(p));
    }
    let conf = std::fs::read_to_string(host("/etc/config/qpkg.conf")).ok()?;
    let root = sys::ini_get(&conf, "container-station", "Install_Path")?;
    let p = host(&format!("{}/bin/qnetwork-tool", root.trim_end_matches('/')));
    p.is_file().then_some(p)
}

/// Runs `qnetwork-tool` and reads the JSON it prints; `None` when it is missing, fails or prints something else.
fn qnetwork(args: &[&str], limit: Duration) -> Option<Value> {
    let (code, out, _) = sys::run_split(&tool()?, args, limit)?;
    if code != 0 {
        return None;
    }
    serde_json::from_slice(&out).ok()
}

/// The interfaces a container can have its own address on; empty when Container Station's tool is not there or
/// reports none.
pub fn interfaces() -> Vec<Interface> {
    let limit = Duration::from_secs(10);
    let list = qnetwork(&["vswitch", "list"], limit).map(|v| from_switches(&v)).unwrap_or_default();
    if !list.is_empty() {
        return list;
    }
    qnetwork(&["ethernet", "list"], limit).map(|v| from_ethernet(&v)).unwrap_or_default()
}

/// What the home network said when asked who has an address.
#[derive(Debug, Clone, PartialEq)]
pub enum Probe {
    /// A device answered, with this MAC address.
    Answered(String),
    /// Nobody answered (a device that is off or asleep does not either).
    Silent,
    /// The NAS could not ask.
    Unknown,
}

/// Asks the network of `on` who has `ip` (an ARP probe from the NAS, about two seconds).
pub fn probe(on: &Interface, ip: &str) -> Probe {
    match qnetwork(&["arp", "--iface", &on.probe_on, "--ip", ip, "--format", "json", "--timeout", "2"], Duration::from_secs(6)) {
        Some(v) => probe_answer(&v, ip),
        None => Probe::Unknown,
    }
}

pub fn probe_answer(v: &Value, ip: &str) -> Probe {
    let Some(machines) = v["machines"].as_array() else { return Probe::Unknown };
    machines
        .iter()
        .filter(|m| m["ip"].as_str() == Some(ip))
        .find_map(|m| m["mac"].as_str().and_then(normalize_mac))
        .map(Probe::Answered)
        .unwrap_or(Probe::Silent)
}

/// `aa:bb:cc:dd:ee:ff` in lower case, unicast and not all zeros (`-` separators are taken too).
pub fn normalize_mac(m: &str) -> Option<String> {
    let parts: Vec<&str> = m.trim().split([':', '-']).collect();
    if parts.len() != 6 || parts.iter().any(|p| p.len() != 2) {
        return None;
    }
    let bytes = parts.iter().map(|p| u8::from_str_radix(p, 16).ok()).collect::<Option<Vec<u8>>>()?;
    if bytes[0] & 1 == 1 || bytes.iter().all(|b| *b == 0) {
        return None;
    }
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":"))
}

/// A new locally administered unicast MAC address in Docker's range (`02:42:…`) that `taken` does not have.
pub fn new_mac(taken: impl Fn(&str) -> bool) -> String {
    loop {
        let r = util::random_bytes(4).unwrap_or_else(|_| util::now_millis().to_be_bytes()[4..].to_vec());
        let mac = format!("02:42:{:02x}:{:02x}:{:02x}:{:02x}", r[0], r[1], r[2], r[3]);
        if r.iter().any(|b| *b != 0) && !taken(&mac) {
            return mac;
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The checks of a fixed address

/// What is wrong with `text` as a fixed address on `on`, before asking anyone: its form, the subnet, the addresses
/// a device cannot have.
pub fn address_problem(text: &str, on: &Interface) -> Option<Msg> {
    let text = text.trim();
    if text.is_empty() {
        return Some(msg!("Enter an address, for example 192.168.1.50."));
    }
    let Ok(ip) = text.parse::<Ipv4Addr>() else {
        return Some(msg!("An address looks like 192.168.1.50: four numbers from 0 to 255."));
    };
    let Some(subnet) = on.subnet() else {
        return Some(msg!("This network has no subnet for a fixed address. Choose Automatic (DHCP) instead."));
    };
    let (first, last) = subnet.usable();
    let (first, last) = (first.to_string(), last.to_string());
    if !subnet.contains(ip) {
        return Some(msg!(
            "This address is not on {network}'s network. Use one from {first} to {last}.",
            network = &on.name,
            first = &first,
            last = &last
        ));
    }
    if subnet.prefix < 31 && (ip == subnet.network() || ip == subnet.broadcast()) {
        return Some(msg!("The network keeps this address for itself. Use one from {first} to {last}.", first = &first, last = &last));
    }
    if on.nas_address.as_deref() == Some(text) {
        return Some(msg!("This is the NAS's own address. To share it, choose “Use the NAS's address” instead."));
    }
    if on.gateway.as_deref() == Some(text) {
        return Some(msg!("This is the router's address. Choose another one."));
    }
    None
}

/// The container among `containers` (name, addresses it is set to or has) that uses `ip`, leaving out `except`.
pub fn address_user<'a>(ip: &str, containers: &'a [(String, Vec<String>)], except: &[&str]) -> Option<&'a str> {
    containers.iter().find(|(name, ips)| !except.contains(&name.as_str()) && ips.iter().any(|i| i == ip)).map(|(n, _)| n.as_str())
}

pub fn used_by_container(name: &str) -> Msg {
    msg!("The container {name} already uses this address. Choose another one.", name = name)
}

pub fn used_on_the_network(mac: &str) -> Msg {
    msg!("A device is using this address right now (MAC address {mac}). Choose another one.", mac = mac)
}

// ---------------------------------------------------------------------------------------------------------------
// qnet networks

/// The `qnet` network on `iface` a container joins: for a fixed address one with the same subnet, for DHCP one
/// without a fixed subnet. The interface is in the IPAM options (and the driver's, for networks made by newer
/// Container Stations).
pub fn pick_network(networks: &[Value], dhcp: bool, iface: &str, subnet: Option<&str>) -> Option<String> {
    let want = if dhcp { None } else { Some(subnet.and_then(Subnet::parse)?) };
    let mut names: Vec<String> = networks
        .iter()
        .filter(|n| n["Driver"].as_str() == Some("qnet"))
        .filter(|n| n["IPAM"]["Options"]["iface"].as_str().or_else(|| n["Options"]["iface"].as_str()) == Some(iface))
        .filter(|n| {
            let subnets: Vec<Option<Subnet>> = n["IPAM"]["Config"]
                .as_array()
                .map(|a| a.iter().map(|c| c["Subnet"].as_str().and_then(Subnet::parse)).collect())
                .unwrap_or_default();
            match want {
                Some(w) => subnets.contains(&Some(w)),
                None => subnets.is_empty() || subnets.iter().any(|s| s.is_some_and(|s| s.prefix == 0)),
            }
        })
        .filter_map(|n| n["Name"].as_str().map(str::to_string))
        .collect();
    names.sort();
    names.into_iter().next()
}

/// The name and `POST /networks/create` body of the network this package makes when none fits. Both the driver
/// and the IPAM get the interface: without the driver's option Container Station refuses to create it.
pub fn network_body(dhcp: bool, on: &Interface) -> (String, Value) {
    let name = format!("qnet-{}-{}-icv", if dhcp { "dhcp" } else { "static" }, on.iface);
    let config = if dhcp {
        json!([])
    } else {
        let mut c = serde_json::Map::new();
        c.insert("Subnet".into(), json!(on.subnet.clone().unwrap_or_default()));
        if let Some(g) = &on.gateway {
            c.insert("Gateway".into(), json!(g));
        }
        json!([c])
    };
    let body = json!({
        "Name": name,
        "Driver": "qnet",
        "CheckDuplicate": true,
        "Options": { "iface": on.iface },
        "IPAM": { "Driver": "qnet", "Options": { "iface": on.iface }, "Config": config },
        "Labels": { LABEL_CREATED: "1" },
    });
    (name, body)
}

// ---------------------------------------------------------------------------------------------------------------
// Where the service reaches this manager

/// The address of this manager as the service's container reaches it: `override_url` when set; for a container on
/// the NAS's address, the gateway of Docker's bridge network (the NAS as such a container sees it); for a container
/// with its own address, the NAS's own address on that network (a `qnet` container and the NAS reach each other).
/// QTS's administration port (HTTP) either way.
pub fn manager_url(
    override_url: Option<&str>,
    own_address: bool,
    nas_address: Option<&str>,
    bridge_gateway: Option<&str>,
    port: u16,
) -> String {
    if let Some(v) = override_url.map(|v| v.trim().trim_end_matches('/')).filter(|v| v.starts_with("http://") || v.starts_with("https://"))
    {
        return v.to_string();
    }
    let ok = |a: &&str| a.parse::<Ipv4Addr>().is_ok();
    let bridge = bridge_gateway.filter(ok).unwrap_or("172.17.0.1");
    let host = if own_address { nas_address.filter(ok).unwrap_or(bridge) } else { bridge };
    format!("http://{host}:{port}/IcloudVault/api/service/v1")
}

// ---------------------------------------------------------------------------------------------------------------
// The domain name

/// The longest domain name (RFC 1123).
pub const MAX_DOMAIN: usize = 253;
/// How long a DNS check waits for the NAS's resolver.
pub const LOOKUP_LIMIT: Duration = Duration::from_secs(2);

/// A domain name as it is kept: without the spaces around it or a dot at its end, in lower case.
pub fn normalize_domain(text: &str) -> String {
    text.trim().trim_end_matches('.').to_ascii_lowercase()
}

/// What is wrong with a domain name (normalised); `None` for a good one, and for none (`""`). An RFC 1123 host name
/// with at least one dot whose last part is not a number, at most 253 characters.
pub fn domain_problem(d: &str) -> Option<Msg> {
    if d.is_empty() {
        return None;
    }
    if d.len() > MAX_DOMAIN {
        return Some(msg!("The name is too long: 253 characters at most."));
    }
    let letters = || msg!("The name can only use letters, digits, hyphens and dots, for example photos.example.com.");
    if !d.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'.') {
        return Some(letters());
    }
    if !d.contains('.') {
        return Some(msg!("Enter the whole name, with at least one dot, for example photos.example.com."));
    }
    if d.split('.').all(|l| !l.is_empty() && l.bytes().all(|c| c.is_ascii_digit())) {
        return Some(msg!("This is an address, not a name. Enter a name, for example photos.example.com."));
    }
    let label = |l: &str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-');
    let last_is_number = d.rsplit('.').next().is_some_and(|l| l.bytes().all(|c| c.is_ascii_digit()));
    if !d.split('.').all(label) || last_is_number {
        return Some(letters());
    }
    None
}

/// What the NAS's resolver said about a name.
#[derive(Debug, Clone, PartialEq)]
pub enum Lookup {
    /// Its IPv4 addresses; none when the name has no address (or the resolver does not know it).
    Found(Vec<Ipv4Addr>),
    /// The resolver did not answer within the limit.
    TimedOut,
}

/// Looks `name` up with the NAS's resolver, giving up after `limit`. The tests' resolver (`ICVQ_TEST_DNS`) stands in
/// for it in debug builds.
pub fn resolve(name: &str, limit: Duration) -> Lookup {
    let name = name.to_string();
    match util::test_env("ICVQ_TEST_DNS") {
        Some(table) => resolve_with(limit, move || stand_in(&table, &name)),
        None => resolve_with(limit, move || system_lookup(&name)),
    }
}

/// Runs `lookup` on a thread of its own and waits for it at most `limit`, so a slow resolver never holds the request
/// (the thread ends with the program).
pub fn resolve_with(limit: Duration, lookup: impl FnOnce() -> Vec<Ipv4Addr> + Send + 'static) -> Lookup {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(lookup());
    });
    match rx.recv_timeout(limit) {
        Ok(mut v) => {
            v.sort();
            v.dedup();
            Lookup::Found(v)
        }
        Err(_) => Lookup::TimedOut,
    }
}

fn system_lookup(name: &str) -> Vec<Ipv4Addr> {
    (name, 0u16)
        .to_socket_addrs()
        .map(|it| {
            it.filter_map(|a| match a {
                SocketAddr::V4(v4) => Some(*v4.ip()),
                SocketAddr::V6(_) => None,
            })
            .collect()
        })
        .unwrap_or_default()
}

/// The tests' resolver: a JSON file of names and their addresses (`{"photos.example.com": ["192.168.1.20"]}`); a
/// name that is `"slow"` never answers in time, any other is not found.
fn stand_in(file: &str, name: &str) -> Vec<Ipv4Addr> {
    let table: Value = std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    match &table[name] {
        Value::String(s) if s == "slow" => {
            std::thread::sleep(Duration::from_secs(30));
            Vec::new()
        }
        Value::Array(a) => a.iter().filter_map(|v| v.as_str()?.parse().ok()).collect(),
        _ => Vec::new(),
    }
}

/// The NAS's own IPv4 addresses in a `/proc/net/fib_trie` (the entries marked `/32 host LOCAL`), without loopback
/// and link-local ones.
pub fn local_addresses_in(fib_trie: &str) -> Vec<Ipv4Addr> {
    let mut out = Vec::new();
    let mut last: Option<Ipv4Addr> = None;
    for line in fib_trie.lines() {
        let t = line.trim_start_matches([' ', '|', '+', '-']).trim();
        if let Ok(a) = t.parse::<Ipv4Addr>() {
            last = Some(a);
        } else if t.starts_with("/32 host LOCAL")
            && let Some(a) = last
            && !a.is_loopback()
            && !a.is_link_local()
            && !out.contains(&a)
        {
            out.push(a);
        }
    }
    out
}

/// The NAS's own IPv4 addresses, on every interface.
pub fn local_addresses() -> Vec<Ipv4Addr> {
    std::fs::read_to_string(host("/proc/net/fib_trie")).map(|t| local_addresses_in(&t)).unwrap_or_default()
}

/// The answer of `POST /check/domain`: what `lookup` found, against the addresses the website has (`expected`, the
/// first one being the one to point the name at; none when it has no address yet).
pub fn domain_answer(expected: &[Ipv4Addr], lookup: &Lookup) -> Value {
    let text = |v: &[Ipv4Addr]| v.iter().map(Ipv4Addr::to_string).collect::<Vec<_>>();
    let (state, resolves): (&str, &[Ipv4Addr]) = match lookup {
        Lookup::TimedOut => ("unchecked", &[]),
        Lookup::Found(v) if v.is_empty() => ("missing", &[]),
        Lookup::Found(v) if expected.is_empty() => ("found", v),
        Lookup::Found(v) if v.iter().any(|a| expected.contains(a)) => ("here", v),
        Lookup::Found(v) => ("elsewhere", v),
    };
    json!({ "valid": true, "state": state, "resolves": text(resolves), "expected": text(expected), "msg": null })
}

/// The answer of `POST /check/domain` for a name that is not one.
pub fn domain_refused(problem: Msg) -> Value {
    json!({ "valid": false, "state": null, "resolves": [], "expected": [], "msg": problem })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn lan() -> Interface {
        let v = json!({ "switches": [{ "name": "qvs0", "display_name": "Virtual Switch 1", "subnet": "192.168.1.0/24",
            "gateway": "192.168.1.1/24", "ipv4": "192.168.1.20/24", "default_gateway": true,
            "ifaces": [{ "name": "bond0", "display_name": "Adapter 1+2" }] }] });
        from_switches(&v).remove(0)
    }

    #[test]
    fn subnets() {
        let s = Subnet::parse("192.168.1.64/26").unwrap();
        assert_eq!(s.network(), Ipv4Addr::new(192, 168, 1, 64));
        assert_eq!(s.broadcast(), Ipv4Addr::new(192, 168, 1, 127));
        assert!(s.contains(Ipv4Addr::new(192, 168, 1, 100)));
        assert!(!s.contains(Ipv4Addr::new(192, 168, 1, 128)));
        assert_eq!(s.usable(), (Ipv4Addr::new(192, 168, 1, 65), Ipv4Addr::new(192, 168, 1, 126)));
        assert_eq!(Subnet::parse("192.168.1.77/24").unwrap().to_string(), "192.168.1.0/24");
        assert_eq!(Subnet::parse("0.0.0.0/0").unwrap().prefix, 0);
        assert_eq!(Subnet::parse("192.168.1.0/33"), None);
        assert_eq!(Subnet::parse("192.168.1.0"), None);
        assert_eq!(Subnet::parse("192.168.1.4/31").unwrap().usable().0, Ipv4Addr::new(192, 168, 1, 4));
    }

    #[test]
    fn reads_the_virtual_switches() {
        let v = json!({ "switches": [
            { "name": "docker0", "display_name": "Container network", "subnet": "10.0.0.0/24", "ipv4": "10.0.0.1/24" },
            { "name": "qvs0", "display_name": "Virtual Switch 1", "subnet": "192.168.1.0/24", "gateway": "192.168.1.1/24",
              "ipv4": "192.168.1.20/24", "default_gateway": false,
              "ifaces": [{ "name": "bond0", "display_name": "Adapter 1+2" }, { "name": "eth2" }] },
        ] });
        let list = from_switches(&v);
        assert_eq!(list.len(), 2, "the switch without an interface is left out");
        let i = &list[0];
        assert_eq!((i.iface.as_str(), i.name.as_str(), i.switch_name.as_deref()), ("bond0", "Adapter 1+2", Some("Virtual Switch 1")));
        assert_eq!(i.subnet.as_deref(), Some("192.168.1.0/24"));
        assert_eq!((i.gateway.as_deref(), i.nas_address.as_deref()), (Some("192.168.1.1"), Some("192.168.1.20")));
        assert_eq!((i.first.as_deref(), i.last.as_deref()), (Some("192.168.1.1"), Some("192.168.1.254")));
        assert_eq!(i.probe_on, "qvs0");
        assert!(i.default && !list[1].default, "the first one is the default when none is marked");
        assert_eq!(list[1].name, "eth2");
        let shown = serde_json::to_value(i).unwrap();
        assert!(shown.get("probeOn").is_none());
        assert_eq!(shown["nasAddress"], "192.168.1.20");
    }

    #[test]
    fn reads_plain_interfaces() {
        let v = json!({ "ifaces": [
            { "name": "eth0", "display_name": "Adapter 1", "subnet": "192.168.1.0/24", "gateway": "192.168.1.1/24", "ipv4": "192.168.1.20/24" },
            { "name": "eth1", "display_name": "Adapter 2", "ipv4": "" },
        ] });
        let list = from_ethernet(&v);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].probe_on.as_str(), list[0].switch_name.as_deref()), ("eth0", None));
    }

    #[test]
    fn probes() {
        let v = json!({ "machines": [{ "ip": "192.168.1.50", "mac": "A4:83:E7:12:9C:01" }] });
        assert_eq!(probe_answer(&v, "192.168.1.50"), Probe::Answered("a4:83:e7:12:9c:01".into()));
        assert_eq!(probe_answer(&json!({ "machines": [{ "ip": "192.168.1.51", "mac": "" }] }), "192.168.1.51"), Probe::Silent);
        assert_eq!(probe_answer(&json!({ "machines": [] }), "192.168.1.51"), Probe::Silent);
        assert_eq!(probe_answer(&json!({ "error": "x" }), "192.168.1.51"), Probe::Unknown);
    }

    #[test]
    fn mac_addresses() {
        assert_eq!(normalize_mac("02-42-5E-7A-21-0C").as_deref(), Some("02:42:5e:7a:21:0c"));
        assert_eq!(normalize_mac("01:00:5e:00:00:01"), None, "multicast");
        assert_eq!(normalize_mac("00:00:00:00:00:00"), None);
        assert_eq!(normalize_mac("02:42:5e:7a:21"), None);
        let m = new_mac(|_| false);
        assert!(m.starts_with("02:42:") && normalize_mac(&m).as_deref() == Some(m.as_str()));
    }

    #[test]
    fn fixed_addresses() {
        let on = lan();
        let key = |t: &str| address_problem(t, &on).map(|m| m.key);
        assert_eq!(key("").as_deref(), Some("Enter an address, for example 192.168.1.50."));
        assert_eq!(key("192.168.1").as_deref(), Some("An address looks like 192.168.1.50: four numbers from 0 to 255."));
        assert_eq!(key("192.168.1.300").as_deref(), Some("An address looks like 192.168.1.50: four numbers from 0 to 255."));
        let outside = address_problem("10.0.0.50", &on).unwrap();
        assert_eq!(outside.key, "This address is not on {network}'s network. Use one from {first} to {last}.");
        assert_eq!(outside.english(), "This address is not on Adapter 1+2's network. Use one from 192.168.1.1 to 192.168.1.254.");
        assert_eq!(key("192.168.1.0").as_deref(), Some("The network keeps this address for itself. Use one from {first} to {last}."));
        assert_eq!(key("192.168.1.255").as_deref(), Some("The network keeps this address for itself. Use one from {first} to {last}."));
        assert_eq!(
            key("192.168.1.20").as_deref(),
            Some("This is the NAS's own address. To share it, choose “Use the NAS's address” instead.")
        );
        assert_eq!(key("192.168.1.1").as_deref(), Some("This is the router's address. Choose another one."));
        assert_eq!(key(" 192.168.1.50 "), None);
        let mut bare = on.clone();
        bare.subnet = None;
        assert_eq!(
            address_problem("192.168.1.50", &bare).unwrap().key,
            "This network has no subnet for a fixed address. Choose Automatic (DHCP) instead."
        );
    }

    #[test]
    fn who_uses_an_address() {
        let list = vec![
            ("homebridge".to_string(), vec!["192.168.1.30".to_string()]),
            ("icloud-vault".to_string(), vec!["192.168.1.50".to_string()]),
        ];
        assert_eq!(address_user("192.168.1.30", &list, &["icloud-vault"]), Some("homebridge"));
        assert_eq!(address_user("192.168.1.50", &list, &["icloud-vault"]), None);
        assert_eq!(address_user("192.168.1.99", &list, &[]), None);
    }

    fn networks() -> Vec<Value> {
        vec![
            json!({ "Name": "bridge", "Driver": "bridge", "IPAM": { "Config": [{ "Subnet": "172.17.0.0/16" }] } }),
            json!({ "Name": "qnet-static-bond0-a1b2c3", "Driver": "qnet", "IPAM": { "Options": { "iface": "bond0" }, "Config": [{ "Subnet": "192.168.1.0/24", "Gateway": "192.168.1.1" }] }, "Options": {} }),
            json!({ "Name": "qnet-dhcp-bond0-icv", "Driver": "qnet", "IPAM": { "Options": { "iface": "bond0" }, "Config": [{ "Subnet": "0.0.0.0/0" }] }, "Options": { "iface": "bond0" } }),
            json!({ "Name": "qnet-static-eth1-x", "Driver": "qnet", "IPAM": { "Options": { "iface": "eth1" }, "Config": [{ "Subnet": "192.168.1.0/24" }] } }),
        ]
    }

    #[test]
    fn picks_a_network_that_fits() {
        let n = networks();
        assert_eq!(pick_network(&n, false, "bond0", Some("192.168.1.0/24")).as_deref(), Some("qnet-static-bond0-a1b2c3"));
        assert_eq!(pick_network(&n, false, "bond0", Some("10.0.0.0/24")), None);
        assert_eq!(pick_network(&n, false, "bond0", None), None);
        assert_eq!(pick_network(&n, true, "bond0", None).as_deref(), Some("qnet-dhcp-bond0-icv"));
        assert_eq!(pick_network(&n, true, "eth1", None), None);
    }

    #[test]
    fn makes_a_network() {
        let on = lan();
        let (name, body) = network_body(true, &on);
        assert_eq!(name, "qnet-dhcp-bond0-icv");
        assert_eq!((body["Options"]["iface"].as_str(), body["IPAM"]["Options"]["iface"].as_str()), (Some("bond0"), Some("bond0")));
        assert_eq!(body["IPAM"]["Config"], json!([]));
        let (name, body) = network_body(false, &on);
        assert_eq!(name, "qnet-static-bond0-icv");
        assert_eq!(body["IPAM"]["Config"], json!([{ "Subnet": "192.168.1.0/24", "Gateway": "192.168.1.1" }]));
        assert_eq!(body["Labels"][LABEL_CREATED], "1");
    }

    #[test]
    fn domain_names() {
        assert_eq!(normalize_domain("  Photos.Example.COM. "), "photos.example.com");
        assert_eq!(domain_problem(""), None, "none");
        let longest_label = format!("{}.com", "a".repeat(63));
        for good in ["photos.example.com", "a.b", "my-nas.local", "x1.example.co.uk", &longest_label] {
            assert_eq!(domain_problem(good), None, "{good}");
        }
        let key = |d: &str| domain_problem(d).map(|m| m.key).unwrap_or_default();
        let letters = "The name can only use letters, digits, hyphens and dots, for example photos.example.com.";
        let too_long_label = format!("{}.com", "a".repeat(64));
        for bad in [
            "photos_1.example.com",
            "photos example.com",
            "fotos.ex\u{e4}mple.com",
            "-photos.example.com",
            "photos-.example.com",
            "photos..example.com",
            ".example.com",
            "photos.123",
            &too_long_label,
        ] {
            assert_eq!(key(bad), letters, "{bad}");
        }
        assert_eq!(key("photos"), "Enter the whole name, with at least one dot, for example photos.example.com.");
        assert_eq!(key("192.168.1.50"), "This is an address, not a name. Enter a name, for example photos.example.com.");
        let long = format!("{}.example.com", ["a".repeat(60), "b".repeat(60), "c".repeat(60), "d".repeat(60)].join("."));
        assert!(long.len() > MAX_DOMAIN);
        assert_eq!(key(&long), "The name is too long: 253 characters at most.");
        let longest = format!("{}.{}.{}.{}", "a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61));
        assert_eq!((longest.len(), domain_problem(&longest)), (MAX_DOMAIN, None));
    }

    #[test]
    fn looks_names_up_without_waiting_for_a_slow_resolver() {
        let a = Ipv4Addr::new(192, 168, 1, 20);
        let b = Ipv4Addr::new(192, 168, 1, 8);
        assert_eq!(resolve_with(Duration::from_secs(5), move || vec![b, a, a]), Lookup::Found(vec![b, a]));
        assert_eq!(resolve_with(Duration::from_secs(5), Vec::new), Lookup::Found(vec![]));
        let began = std::time::Instant::now();
        let slow = resolve_with(Duration::from_millis(100), move || {
            std::thread::sleep(Duration::from_secs(3));
            vec![a]
        });
        assert_eq!(slow, Lookup::TimedOut);
        assert!(began.elapsed() < Duration::from_secs(2), "it did not wait for the resolver");
    }

    #[test]
    fn the_tests_resolver_reads_its_table() {
        let file = std::env::temp_dir().join(format!("icvq-dns-{}.json", std::process::id()));
        std::fs::write(&file, r#"{"photos.example.com": ["192.168.1.20", "nonsense"], "slow.example.com": "slow"}"#).unwrap();
        let f = file.display().to_string();
        assert_eq!(stand_in(&f, "photos.example.com"), vec![Ipv4Addr::new(192, 168, 1, 20)]);
        assert!(stand_in(&f, "other.example.com").is_empty());
        let _ = std::fs::remove_file(&file);
        assert!(stand_in(&f, "photos.example.com").is_empty(), "no table: nothing is found");
    }

    #[test]
    fn finds_the_nas_addresses() {
        let fib = "Main:
  +-- 0.0.0.0/0 3 0 5
     |-- 0.0.0.0
        /0 universe UNICAST
     +-- 127.0.0.0/8 2 0 2
        +-- 127.0.0.0/31 1 0 0
           |-- 127.0.0.0
              /32 link BROADCAST
              /8 host LOCAL
           |-- 127.0.0.1
              /32 host LOCAL
     +-- 192.168.1.0/24 2 0 1
        |-- 192.168.1.0
           /32 link BROADCAST
           /24 link UNICAST
        |-- 192.168.1.20
           /32 host LOCAL
        |-- 192.168.1.255
           /32 link BROADCAST
     |-- 169.254.1.2
        /32 host LOCAL
Local:
     |-- 10.0.0.2
        /32 host LOCAL
     |-- 192.168.1.20
        /32 host LOCAL
";
        assert_eq!(local_addresses_in(fib), vec![Ipv4Addr::new(192, 168, 1, 20), Ipv4Addr::new(10, 0, 0, 2)]);
        assert!(local_addresses_in("").is_empty());
    }

    #[test]
    fn answers_a_dns_check() {
        let here = Ipv4Addr::new(192, 168, 1, 20);
        let other = Ipv4Addr::new(192, 168, 1, 8);
        let state = |expected: &[Ipv4Addr], l: Lookup| domain_answer(expected, &l)["state"].as_str().unwrap().to_string();
        assert_eq!(state(&[here], Lookup::Found(vec![other, here])), "here");
        assert_eq!(state(&[here], Lookup::Found(vec![other])), "elsewhere");
        assert_eq!(state(&[here], Lookup::Found(vec![])), "missing");
        assert_eq!(state(&[], Lookup::Found(vec![])), "missing");
        assert_eq!(state(&[], Lookup::Found(vec![other])), "found", "no address to compare with");
        assert_eq!(state(&[here], Lookup::TimedOut), "unchecked");
        let v = domain_answer(&[here, Ipv4Addr::new(10, 0, 0, 2)], &Lookup::Found(vec![other]));
        assert_eq!(
            v,
            json!({ "valid": true, "state": "elsewhere", "resolves": ["192.168.1.8"], "expected": ["192.168.1.20", "10.0.0.2"], "msg": null })
        );
        let refused = domain_refused(domain_problem("photos").unwrap());
        assert_eq!((refused["valid"].as_bool(), refused["state"].clone()), (Some(false), Value::Null));
    }

    #[test]
    fn where_the_service_reaches_the_manager() {
        let url = |o: Option<&str>, own: bool, nas: Option<&str>, gw: Option<&str>| manager_url(o, own, nas, gw, 8080);
        assert_eq!(url(None, false, Some("192.168.1.20"), Some("172.18.0.1")), "http://172.18.0.1:8080/IcloudVault/api/service/v1");
        assert_eq!(url(None, false, None, None), "http://172.17.0.1:8080/IcloudVault/api/service/v1");
        assert_eq!(url(None, true, Some("192.168.1.20"), Some("172.18.0.1")), "http://192.168.1.20:8080/IcloudVault/api/service/v1");
        assert_eq!(url(None, true, None, Some("172.18.0.1")), "http://172.18.0.1:8080/IcloudVault/api/service/v1");
        assert_eq!(url(Some("http://10.0.0.2:8080/x/"), true, Some("192.168.1.20"), None), "http://10.0.0.2:8080/x");
        assert_eq!(url(Some("ftp://nope"), false, None, None), "http://172.17.0.1:8080/IcloudVault/api/service/v1");
    }
}
