//! Tailscale detection, identity verification, and peer discovery behind a trait so collaboration
//! works over real tailnets and can be tested deterministically without one.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr},
    sync::{
        Arc, RwLock,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Error, ErrorCode, Result, platform, process};

/// Default TCP port used to discover and connect to Marrow instances on a tailnet.
pub const DEFAULT_PORT: u16 = 47_319;
/// Range probed when multiple Marrow windows run on the same device.
pub const PORT_RANGE_END: u16 = 47_329;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TailscaleState {
    NotInstalled,
    Stopped,
    NeedsLogin,
    Running,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerIdentity {
    /// Tailscale login name (e.g. `alex@example.com`), verified by `tailscale whois`.
    pub login: String,
    /// Human-readable display name reported by Tailscale.
    pub display_name: String,
    /// Device hostname on the tailnet.
    pub device_name: String,
    /// Tailscale node ID when available.
    pub node_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscalePeer {
    pub id: String,
    pub login: String,
    pub display_name: String,
    pub device_name: String,
    pub dns_name: String,
    pub ips: Vec<String>,
    pub online: bool,
    pub os: String,
    /// True when the peer belongs to the same Tailscale user account (for personal backups).
    pub is_own_device: bool,
    /// The region everything goes through, while there is no direct connection.
    #[serde(default)]
    pub relay: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub state: TailscaleState,
    pub self_identity: Option<PeerIdentity>,
    pub self_ips: Vec<String>,
    pub tailnet_name: Option<String>,
    pub peers: Vec<TailscalePeer>,
    /// Plain-language next step for the current operating system when not ready.
    pub next_step: Option<String>,
    pub raw_error: Option<String>,
}

/// Abstract interface to Tailscale so tests and future LocalAPI transports swap cleanly.
pub trait TailscaleProvider: Send + Sync {
    fn status(&self) -> TailscaleStatus;

    /// Returns the local Tailscale IP address Marrow must bind to.
    fn local_bind_ip(&self) -> Result<IpAddr>;

    /// Resolves the authenticated peer identity for an incoming socket IP using Tailscale itself,
    /// never trusting a name sent over the wire.
    fn who_is(&self, ip: IpAddr) -> Result<PeerIdentity>;

    /// How slow the network pretends to be, for tests.
    fn conditions(&self) -> crate::live::net::Conditions {
        crate::live::net::Conditions::default()
    }

    /// Whether a given bind or peer IP is allowed by this provider.
    fn is_allowed_ip(&self, ip: IpAddr) -> bool {
        is_tailscale_ip(ip)
    }
}

/// Returns true iff `ip` lies inside Tailscale's CGNAT IPv4 range (`100.64.0.0/10`) or Tailscale's
/// ULA IPv6 prefix (`fd7a:115c:a1e0::/48`).
pub fn is_tailscale_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            a == 100 && (b & 0b1100_0000) == 64
        }
        IpAddr::V6(v6) => {
            let seg = v6.segments();
            seg[0] == 0xfd7a && seg[1] == 0x115c && seg[2] == 0xa1e0
        }
    }
}

/// OS-specific guidance when Tailscale is missing, stopped, or signed out.
pub fn next_step_for(platform_name: &str, state: &TailscaleState) -> Option<String> {
    match (platform_name, state) {
        (_, TailscaleState::Running) => None,
        ("win32", TailscaleState::NotInstalled) => Some(
            "Install Tailscale for Windows from https://tailscale.com/download/windows (or run `winget install Tailscale.Tailscale`), then sign in.".to_owned(),
        ),
        ("darwin", TailscaleState::NotInstalled) => Some(
            "Install Tailscale from the Mac App Store or https://tailscale.com/download/mac (or `brew install --cask tailscale`), then open it and sign in.".to_owned(),
        ),
        (_, TailscaleState::NotInstalled) => Some(
            "Install Tailscale for Linux with `curl -fsSL https://tailscale.com/install.sh | sh`, then run `sudo tailscale up`.".to_owned(),
        ),
        ("win32", TailscaleState::Stopped) => Some(
            "Start the Tailscale app from the Start menu or system tray (or start the Tailscale Windows service).".to_owned(),
        ),
        ("darwin", TailscaleState::Stopped) => Some(
            "Open the Tailscale app from Applications or the menu bar and click Connect.".to_owned(),
        ),
        (_, TailscaleState::Stopped) => Some(
            "Start the Tailscale daemon with `sudo systemctl enable --now tailscaled`, then run `sudo tailscale up`.".to_owned(),
        ),
        ("win32", TailscaleState::NeedsLogin) => Some(
            "Click the Tailscale icon in the Windows system tray and sign in to your tailnet (or run `tailscale up`).".to_owned(),
        ),
        ("darwin", TailscaleState::NeedsLogin) => Some(
            "Click the Tailscale icon in the macOS menu bar and sign in to your tailnet.".to_owned(),
        ),
        (_, TailscaleState::NeedsLogin) => Some(
            "Run `sudo tailscale up` in a terminal and open the login link in your browser.".to_owned(),
        ),
    }
}

/// Real Tailscale provider backed by the installed `tailscale` CLI.
#[derive(Debug, Default)]
pub struct CliTailscaleProvider;

impl CliTailscaleProvider {
    fn find_cli() -> Option<String> {
        if let Some(found) = platform::find_program("tailscale") {
            return Some(found.to_string_lossy().into_owned());
        }
        // Standard installation fallbacks when PATH was not refreshed yet.
        let candidates: &[&str] = if crate::platform::IS_WINDOWS {
            &[r"C:\Program Files\Tailscale\tailscale.exe"]
        } else if crate::platform::IS_MACOS {
            &[
                "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
                "/usr/local/bin/tailscale",
                "/opt/homebrew/bin/tailscale",
            ]
        } else {
            &["/usr/bin/tailscale", "/usr/local/bin/tailscale"]
        };
        candidates
            .iter()
            .find(|path| std::path::Path::new(path).is_file())
            .map(|path| (*path).to_owned())
    }
}

impl TailscaleProvider for CliTailscaleProvider {
    fn status(&self) -> TailscaleStatus {
        let Some(cli) = Self::find_cli() else {
            return TailscaleStatus {
                state: TailscaleState::NotInstalled,
                self_identity: None,
                self_ips: Vec::new(),
                tailnet_name: None,
                peers: Vec::new(),
                next_step: next_step_for(platform::NAME, &TailscaleState::NotInstalled),
                raw_error: None,
            };
        };
        let run = process::Run {
            program: cli,
            args: vec!["status".to_owned(), "--json".to_owned()],
            cwd: platform::home(),
            env: HashMap::new(),
            input: None,
        };
        match process::run(&run) {
            Ok(out) => parse_status_json(&out.stdout, &out.stderr, out.code, platform::NAME),
            Err(err) => TailscaleStatus {
                state: TailscaleState::Stopped,
                self_identity: None,
                self_ips: Vec::new(),
                tailnet_name: None,
                peers: Vec::new(),
                next_step: next_step_for(platform::NAME, &TailscaleState::Stopped),
                raw_error: Some(err.message),
            },
        }
    }

    fn local_bind_ip(&self) -> Result<IpAddr> {
        let status = self.status();
        if status.state != TailscaleState::Running {
            return Err(Error::new(
                ErrorCode::Unknown,
                status
                    .next_step
                    .unwrap_or_else(|| "Tailscale is not running".to_owned()),
            ));
        }
        status
            .self_ips
            .iter()
            .filter_map(|raw| raw.parse::<IpAddr>().ok())
            .find(|ip| is_tailscale_ip(*ip) && ip.is_ipv4())
            .or_else(|| {
                status
                    .self_ips
                    .iter()
                    .filter_map(|raw| raw.parse::<IpAddr>().ok())
                    .find(|ip| is_tailscale_ip(*ip))
            })
            .ok_or_else(|| {
                Error::new(
                    ErrorCode::Unknown,
                    "No Tailscale IP address was assigned to this device",
                )
            })
    }

    fn who_is(&self, ip: IpAddr) -> Result<PeerIdentity> {
        if !is_tailscale_ip(ip) {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!("Rejected non-Tailscale address {ip}"),
            ));
        }
        let Some(cli) = Self::find_cli() else {
            return Err(Error::new(ErrorCode::Unknown, "Tailscale is not installed"));
        };
        let run = process::Run {
            program: cli,
            args: vec!["whois".to_owned(), "--json".to_owned(), ip.to_string()],
            cwd: platform::home(),
            env: HashMap::new(),
            input: None,
        };
        let out = process::run(&run)?;
        if out.code != Some(0) {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!(
                    "Tailscale could not verify peer {ip}: {}",
                    out.stderr.trim()
                ),
            ));
        }
        parse_whois_json(&out.stdout)
    }
}

/// Parses `tailscale status --json` output into a structured [`TailscaleStatus`].
pub fn parse_status_json(
    stdout: &str,
    stderr: &str,
    exit_code: Option<i32>,
    platform_name: &str,
) -> TailscaleStatus {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        let lower = stderr.to_ascii_lowercase();
        let state = if lower.contains("logged out") || lower.contains("needs login") {
            TailscaleState::NeedsLogin
        } else {
            TailscaleState::Stopped
        };
        return TailscaleStatus {
            state: state.clone(),
            self_identity: None,
            self_ips: Vec::new(),
            tailnet_name: None,
            peers: Vec::new(),
            next_step: next_step_for(platform_name, &state),
            raw_error: (!stderr.trim().is_empty()).then(|| stderr.trim().to_owned()),
        };
    }

    let Ok(root) = serde_json::from_str::<Value>(trimmed) else {
        let state = TailscaleState::Stopped;
        return TailscaleStatus {
            state: state.clone(),
            self_identity: None,
            self_ips: Vec::new(),
            tailnet_name: None,
            peers: Vec::new(),
            next_step: next_step_for(platform_name, &state),
            raw_error: Some("Could not read Tailscale status JSON".to_owned()),
        };
    };

    let backend = root
        .get("BackendState")
        .and_then(Value::as_str)
        .unwrap_or("");
    let state = match backend {
        "Running" => TailscaleState::Running,
        "NeedsLogin" | "NeedsMachineAuth" | "NoState" => TailscaleState::NeedsLogin,
        "Stopped" | "Starting" => TailscaleState::Stopped,
        _ if exit_code != Some(0) => TailscaleState::Stopped,
        _ => TailscaleState::Stopped,
    };

    let users = root.get("User").and_then(Value::as_object);
    let user_info = |user_id: u64| -> (String, String) {
        let key = user_id.to_string();
        if let Some(u) = users.and_then(|map| map.get(&key)) {
            let login = u
                .get("LoginName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let display = u
                .get("DisplayName")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&login)
                .to_owned();
            (login, display)
        } else {
            (String::new(), String::new())
        }
    };

    let self_node = root.get("Self");
    let self_user_id = self_node
        .and_then(|n| n.get("UserID"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let (self_login, self_display) = user_info(self_user_id);
    let self_ips: Vec<String> = self_node
        .and_then(|n| n.get("TailscaleIPs"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let self_identity = self_node.map(|n| {
        let device = clean_device_name(
            n.get("HostName").and_then(Value::as_str).unwrap_or(""),
            n.get("DNSName").and_then(Value::as_str).unwrap_or(""),
        );
        let node_id = n.get("ID").and_then(Value::as_str).unwrap_or("").to_owned();
        PeerIdentity {
            login: self_login.clone(),
            display_name: if self_display.is_empty() {
                device.clone()
            } else {
                self_display.clone()
            },
            device_name: device,
            node_id,
        }
    });

    let tailnet_name = root
        .get("CurrentTailnet")
        .and_then(|t| t.get("Name"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);

    let mut peers = Vec::new();
    if let Some(peer_map) = root.get("Peer").and_then(Value::as_object) {
        for peer in peer_map.values() {
            let uid = peer.get("UserID").and_then(Value::as_u64).unwrap_or(0);
            let (login, display) = user_info(uid);
            let dns_name = peer
                .get("DNSName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim_end_matches('.')
                .to_owned();
            let device_name = clean_device_name(
                peer.get("HostName").and_then(Value::as_str).unwrap_or(""),
                &dns_name,
            );
            let ips: Vec<String> = peer
                .get("TailscaleIPs")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(ToOwned::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let id = peer
                .get("ID")
                .and_then(Value::as_str)
                .unwrap_or(&device_name)
                .to_owned();
            let online = peer.get("Online").and_then(Value::as_bool).unwrap_or(false);
            let os = peer
                .get("OS")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_owned();
            peers.push(TailscalePeer {
                id,
                login: login.clone(),
                display_name: if display.is_empty() {
                    device_name.clone()
                } else {
                    display
                },
                device_name,
                dns_name,
                ips,
                online,
                os,
                is_own_device: self_user_id != 0 && uid == self_user_id,
                relay: relay_of(peer),
            });
        }
    }
    peers.sort_by(|a, b| {
        b.online
            .cmp(&a.online)
            .then_with(|| a.display_name.cmp(&b.display_name))
            .then_with(|| a.device_name.cmp(&b.device_name))
    });

    TailscaleStatus {
        next_step: next_step_for(platform_name, &state),
        state,
        self_identity,
        self_ips,
        tailnet_name,
        peers,
        raw_error: (!stderr.trim().is_empty()).then(|| stderr.trim().to_owned()),
    }
}

pub fn parse_whois_json(stdout: &str) -> Result<PeerIdentity> {
    let root: Value = serde_json::from_str(stdout)
        .map_err(|err| Error::new(ErrorCode::Unknown, format!("Invalid whois output: {err}")))?;
    let user = root.get("UserProfile");
    let node = root.get("Node");
    let login = user
        .and_then(|u| u.get("LoginName"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let display_name = user
        .and_then(|u| u.get("DisplayName"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(&login)
        .to_owned();
    let device_name = clean_device_name(
        node.and_then(|n| n.get("ComputedName"))
            .or_else(|| node.and_then(|n| n.get("Hostinfo").and_then(|h| h.get("Hostname"))))
            .and_then(Value::as_str)
            .unwrap_or(""),
        node.and_then(|n| n.get("Name"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let node_id = node
        .and_then(|n| n.get("StableID"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if login.is_empty() && device_name.is_empty() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            "Tailscale whois returned no identity",
        ));
    }
    Ok(PeerIdentity {
        login: if login.is_empty() {
            device_name.clone()
        } else {
            login
        },
        display_name: if display_name.is_empty() {
            device_name.clone()
        } else {
            display_name
        },
        device_name,
        node_id,
    })
}

/// Only known for devices that something was sent to a moment ago.
fn relay_of(peer: &Value) -> Option<String> {
    let text = |name: &str| peer.get(name).and_then(Value::as_str).unwrap_or("");
    let is_active = peer.get("Active").and_then(Value::as_bool).unwrap_or(false);
    let relay = text("Relay");
    (is_active && text("CurAddr").is_empty() && !relay.is_empty()).then(|| relay.to_owned())
}

fn clean_device_name(hostname: &str, dns_name: &str) -> String {
    let host = hostname.trim();
    if !host.is_empty() {
        return host.to_owned();
    }
    dns_name
        .trim_end_matches('.')
        .split('.')
        .next()
        .unwrap_or("unknown-device")
        .to_owned()
}

/// Deterministic in-memory Tailscale provider for automated multi-peer and loopback testing.
pub struct MockTailscaleProvider {
    pub bind_ip: IpAddr,
    pub self_identity: PeerIdentity,
    pub identities: RwLock<HashMap<IpAddr, PeerIdentity>>,
    pub peers: RwLock<Vec<TailscalePeer>>,
}

impl MockTailscaleProvider {
    pub fn loopback(login: &str, display_name: &str, device_name: &str) -> Self {
        let bind_ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let self_identity = PeerIdentity {
            login: login.to_owned(),
            display_name: display_name.to_owned(),
            device_name: device_name.to_owned(),
            node_id: format!("mock-{device_name}"),
        };
        let mut identities = HashMap::new();
        identities.insert(bind_ip, self_identity.clone());
        Self {
            bind_ip,
            self_identity,
            identities: RwLock::new(identities),
            peers: RwLock::new(Vec::new()),
        }
    }

    pub fn register_identity(&self, ip: IpAddr, identity: PeerIdentity) {
        if let Ok(mut map) = self.identities.write() {
            map.insert(ip, identity);
        }
    }
}

impl TailscaleProvider for MockTailscaleProvider {
    fn status(&self) -> TailscaleStatus {
        TailscaleStatus {
            state: TailscaleState::Running,
            self_identity: Some(self.self_identity.clone()),
            self_ips: vec![self.bind_ip.to_string()],
            tailnet_name: Some("test.ts.net".to_owned()),
            peers: self.peers.read().map(|p| p.clone()).unwrap_or_default(),
            next_step: None,
            raw_error: None,
        }
    }

    fn local_bind_ip(&self) -> Result<IpAddr> {
        Ok(self.bind_ip)
    }

    fn who_is(&self, ip: IpAddr) -> Result<PeerIdentity> {
        let map = self
            .identities
            .read()
            .map_err(|_| Error::unknown("Identity lock poisoned"))?;
        map.get(&ip).cloned().ok_or_else(|| {
            Error::new(
                ErrorCode::NoPermissions,
                format!("No Tailscale identity for {ip}"),
            )
        })
    }

    fn is_allowed_ip(&self, ip: IpAddr) -> bool {
        ip.is_loopback() || is_tailscale_ip(ip)
    }
}

/// A pretended tailnet on this computer, to try live projects with several copies of Marrow. It is
/// described in a file, and only ever uses addresses that nothing outside this computer reaches.
pub struct FakeTailnet {
    file: std::path::PathBuf,
    ip: IpAddr,
    /// Whether this computer is offline, for connections that are open already.
    cut: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FakeNetwork {
    pub people: Vec<FakePerson>,
    pub delay_ms: u64,
    pub jitter_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FakePerson {
    pub ip: IpAddr,
    pub login: String,
    pub name: String,
    pub device: String,
    #[serde(default = "yes")]
    pub online: bool,
}

fn yes() -> bool {
    true
}

impl FakePerson {
    fn identity(&self) -> PeerIdentity {
        PeerIdentity {
            login: self.login.clone(),
            display_name: self.name.clone(),
            device_name: self.device.clone(),
            node_id: self.ip.to_string(),
        }
    }
}

fn read_network(file: &std::path::Path) -> Option<FakeNetwork> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

impl FakeTailnet {
    pub fn new(file: &std::path::Path, ip: IpAddr) -> Result<Self> {
        if !ip.is_loopback() {
            return Err(Error::unknown(
                "A pretended tailnet only works with addresses of this computer",
            ));
        }
        let cut = Arc::new(AtomicBool::new(false));
        let (watched, still) = (file.to_owned(), Arc::downgrade(&cut));
        std::thread::spawn(move || {
            while let Some(cut) = still.upgrade() {
                if let Some(network) = read_network(&watched) {
                    let is_here = |one: &FakePerson| one.ip == ip && one.online;
                    cut.store(!network.people.iter().any(is_here), Ordering::Relaxed);
                }
                drop(cut);
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        });
        Ok(Self {
            file: file.to_owned(),
            ip,
            cut,
        })
    }

    fn network(&self) -> FakeNetwork {
        read_network(&self.file).unwrap_or_default()
    }
}

impl TailscaleProvider for FakeTailnet {
    fn status(&self) -> TailscaleStatus {
        let people = self.network().people;
        let me = people
            .iter()
            .find(|person| person.ip == self.ip && person.online);
        let login = me.map(|me| me.login.clone()).unwrap_or_default();
        let state = if me.is_some() {
            TailscaleState::Running
        } else {
            TailscaleState::Stopped
        };
        TailscaleStatus {
            next_step: next_step_for(platform::NAME, &state),
            state,
            self_identity: me.map(FakePerson::identity),
            self_ips: vec![self.ip.to_string()],
            tailnet_name: Some("pretended".to_owned()),
            peers: people
                .iter()
                .filter(|person| person.ip != self.ip)
                .map(|person| TailscalePeer {
                    id: person.ip.to_string(),
                    login: person.login.clone(),
                    display_name: person.name.clone(),
                    device_name: person.device.clone(),
                    dns_name: String::new(),
                    ips: vec![person.ip.to_string()],
                    online: person.online,
                    os: platform::NAME.to_owned(),
                    is_own_device: person.login == login,
                    relay: None,
                })
                .collect(),
            raw_error: None,
        }
    }

    fn local_bind_ip(&self) -> Result<IpAddr> {
        match self.status().state {
            TailscaleState::Running => Ok(self.ip),
            _ => Err(Error::unknown("Tailscale is not running")),
        }
    }

    fn who_is(&self, ip: IpAddr) -> Result<PeerIdentity> {
        self.network()
            .people
            .iter()
            .find(|person| person.ip == ip)
            .map(FakePerson::identity)
            .ok_or_else(|| Error::new(ErrorCode::NoPermissions, "Nobody has this address"))
    }

    fn conditions(&self) -> crate::live::net::Conditions {
        let network = self.network();
        let is_here = |one: &FakePerson| one.ip == self.ip && one.online;
        self.cut
            .store(!network.people.iter().any(is_here), Ordering::Relaxed);
        crate::live::net::Conditions {
            delay: std::time::Duration::from_millis(network.delay_ms),
            jitter: std::time::Duration::from_millis(network.jitter_ms),
            cut: Some(self.cut.clone()),
        }
    }

    fn is_allowed_ip(&self, ip: IpAddr) -> bool {
        ip.is_loopback()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_tailscale_ipv4_and_ipv6_ranges_only() {
        assert!(is_tailscale_ip("100.64.0.1".parse().unwrap()));
        assert!(is_tailscale_ip("100.127.255.254".parse().unwrap()));
        assert!(!is_tailscale_ip("100.63.255.255".parse().unwrap()));
        assert!(!is_tailscale_ip("100.128.0.1".parse().unwrap()));
        assert!(!is_tailscale_ip("192.168.1.10".parse().unwrap()));
        assert!(!is_tailscale_ip("127.0.0.1".parse().unwrap()));
        assert!(is_tailscale_ip("fd7a:115c:a1e0::1".parse().unwrap()));
        assert!(!is_tailscale_ip("::1".parse().unwrap()));
    }

    #[test]
    fn parses_tailscale_status_and_identifies_own_devices() {
        let sample = r#"{
          "BackendState": "Running",
          "CurrentTailnet": { "Name": "acme.ts.net" },
          "Self": {
            "ID": "n1",
            "UserID": 42,
            "HostName": "workstation",
            "DNSName": "workstation.acme.ts.net.",
            "TailscaleIPs": ["100.64.1.10", "fd7a:115c:a1e0::1"]
          },
          "User": {
            "42": { "LoginName": "alex@acme.dev", "DisplayName": "Alex Rivera" },
            "99": { "LoginName": "sam@acme.dev", "DisplayName": "Sam Chen" }
          },
          "Peer": {
            "k1": {
              "ID": "n2",
              "UserID": 99,
              "HostName": "sam-macbook",
              "DNSName": "sam-macbook.acme.ts.net.",
              "TailscaleIPs": ["100.64.1.20"],
              "Online": true,
              "OS": "macos"
            },
            "k2": {
              "ID": "n3",
              "UserID": 42,
              "HostName": "alex-linux",
              "DNSName": "alex-linux.acme.ts.net.",
              "TailscaleIPs": ["100.64.1.30"],
              "Online": false,
              "OS": "linux"
            }
          }
        }"#;
        let status = parse_status_json(sample, "", Some(0), "win32");
        assert_eq!(status.state, TailscaleState::Running);
        assert_eq!(
            status.self_identity.as_ref().unwrap().login,
            "alex@acme.dev"
        );
        assert_eq!(status.peers.len(), 2);
        assert!(status.peers[0].online);
        assert_eq!(status.peers[0].display_name, "Sam Chen");
        assert!(!status.peers[0].is_own_device);
        assert!(status.peers[1].is_own_device);
    }

    #[test]
    fn gives_platform_specific_instructions_when_missing_or_logged_out() {
        for os in ["win32", "darwin", "linux"] {
            assert!(next_step_for(os, &TailscaleState::NotInstalled).is_some());
            assert!(next_step_for(os, &TailscaleState::Stopped).is_some());
            assert!(next_step_for(os, &TailscaleState::NeedsLogin).is_some());
            assert!(next_step_for(os, &TailscaleState::Running).is_none());
        }
    }

    #[test]
    fn parses_whois_identity() {
        let json = r#"{
          "Node": { "StableID": "abc", "ComputedName": "sam-laptop" },
          "UserProfile": { "LoginName": "sam@example.com", "DisplayName": "Sam" }
        }"#;
        let id = parse_whois_json(json).unwrap();
        assert_eq!(id.login, "sam@example.com");
        assert_eq!(id.display_name, "Sam");
        assert_eq!(id.device_name, "sam-laptop");
    }
}
