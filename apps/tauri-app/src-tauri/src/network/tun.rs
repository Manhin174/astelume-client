//! A controlled split tunnel. The core owns only the ephemeral adapter.
//! We journal each approved /32 before touching the volatile routing table.
//! No default route, DNS override, shell command, elevation or driver install.
use super::{
    chain::Plan,
    core::{CoreKind, ProxyCoreAdapter},
    recovery::RecoveryManager,
    routing::public_ip,
    supervisor::CoreSupervisor,
    system_proxy::{Registry, SystemProxyManager},
};
use crate::backups::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeSet, net::Ipv4Addr};
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows;

const ADDRESS: Ipv4Addr = Ipv4Addr::new(198, 18, 0, 1);
const MUTEX: &str = "请先停止当前内核，解除系统代理并核对租约";
const STALE: &str = "TUN 前提已变化，请刷新后重新确认";
const FOREIGN: &str = "检测到非本次租约的网卡或路由，已停止自动写入";
const BUSY: &str = "无法安全核对 TUN 状态，请检查权限、Wintun 与路由";
const INVALID: &str = "请填写 1 至 32 个互不重复且无路由冲突的公网 IPv4 目标";

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Unsupported,
    NotInstalled,
    PermissionRequired,
    Available,
    Running,
    Degraded,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub state: State,
    pub guidance: &'static str,
    pub conflicts: Vec<&'static str>,
    pub destinations: Vec<Ipv4Addr>,
}
impl Capability {
    fn new(state: State, guidance: &'static str) -> Self {
        Self {
            state,
            guidance,
            conflicts: vec![],
            destinations: vec![],
        }
    }
    fn unsupported() -> Self {
        Self::new(State::Unsupported, "当前平台不支持此能力")
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Privileges {
    windows_tun: Capability,
    macos_network_extension: Capability,
    linux_net_admin: Capability,
}
pub fn capabilities(windows: Option<Capability>) -> Privileges {
    let mac = if cfg!(target_os = "macos") {
        Capability::new(
            State::NotInstalled,
            "需独立签名的 Network Extension、系统批准及 VPN 授权，当前未随包提供",
        )
    } else {
        Capability::unsupported()
    };
    #[cfg(target_os = "linux")]
    let linux = linux_cap(std::fs::read_to_string("/proc/self/status").ok().as_deref());
    #[cfg(not(target_os = "linux"))]
    let linux = Capability::unsupported();
    Privileges {
        windows_tun: windows.unwrap_or_else(|| {
            if cfg!(windows) {
                Capability::new(State::Degraded, BUSY)
            } else {
                Capability::unsupported()
            }
        }),
        macos_network_extension: mac,
        linux_net_admin: linux,
    }
}
#[cfg(any(target_os = "linux", test))]
fn linux_cap(status: Option<&str>) -> Capability {
    let effective = status
        .and_then(|s| s.lines().find_map(|l| l.strip_prefix("CapEff:")))
        .and_then(|s| u64::from_str_radix(s.trim(), 16).ok());
    match effective {
        None => Capability::new(State::Degraded, "无法读取有效进程能力"),
        Some(mask) if mask & (1 << 12) == 0 => Capability::new(
            State::PermissionRequired,
            "独立网络服务需要 CAP_NET_ADMIN 与可访问的 /dev/net/tun，请勿给整个 GUI 提权",
        ),
        _ => Capability::new(
            State::NotInstalled,
            "进程具备 CAP_NET_ADMIN，Linux 专用托管服务尚未安装",
        ),
    }
}

#[derive(Default, Debug, Clone)]
struct Device {
    name: String,
    description: String,
    luid: u64,
    addresses: Vec<Ipv4Addr>,
    tunnel: bool,
}
#[derive(Default, Clone)]
pub(super) struct Inventory {
    elevated: bool,
    driver: bool,
    devices: Vec<Device>,
    dns: Vec<Ipv4Addr>,
    routes: Vec<Route>,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Route {
    destination: Ipv4Addr,
    prefix: u8,
    luid: u64,
    metric: u32,
    managed: bool,
}
impl Route {
    fn intersects(&self, ip: Ipv4Addr, prefix: u8) -> bool {
        self.prefix > 0
            && (u32::from(self.destination) ^ u32::from(ip)).leading_zeros()
                >= u32::from(self.prefix.min(prefix))
    }
}
fn cgnat(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (64..128).contains(&b)
}
impl Inventory {
    fn conflicts(&self, owned: Option<&TunLease>) -> Vec<&'static str> {
        let mut conflicts = BTreeSet::new();
        for device in &self.devices {
            if owned.is_some_and(|l| l.matches(device)) {
                continue;
            }
            let label = format!("{} {}", device.name, device.description).to_lowercase();
            if label.contains("tailscale") || device.addresses.iter().copied().any(cgnat) {
                conflicts.insert("Tailscale / CGNAT");
            }
            if label.contains("wireguard") {
                conflicts.insert("WireGuard");
            }
            if label.contains("openvpn") || label.contains("tap-windows") {
                conflicts.insert("OpenVPN");
            }
            if device.tunnel
                || label.contains("wintun")
                || label.contains("sing-tun")
                || label.contains("tun ")
                || label.ends_with("tun")
                || label.contains("tap adapter")
                || label.contains("astelume-")
                || device
                    .addresses
                    .iter()
                    .any(|ip| (u32::from(*ip) ^ u32::from(ADDRESS)) < 4)
            {
                conflicts.insert("TUN / TAP");
            }
        }
        for route in &self.routes {
            if cgnat(route.destination) {
                conflicts.insert("100.64.0.0/10");
            }
            if route.prefix == 1 {
                conflicts.insert("已有分流路由");
            }
            if route.intersects(ADDRESS, 30) && !owned.is_some_and(|l| l.luid == Some(route.luid)) {
                conflicts.insert("TUN 地址冲突");
            }
        }
        conflicts.into_iter().collect()
    }
    fn allows(&self, ip: Ipv4Addr) -> bool {
        public_ip(ip.into())
            && !self.dns.contains(&ip)
            && !self.routes.iter().any(|r| r.intersects(ip, 32))
    }
    // Changes after startup (including a new DNS server or a second matching
    // route on another adapter) revoke the preflight assumptions.
    fn verifies(&self, lease: &TunLease) -> bool {
        self.elevated
            && self.driver
            && self.devices.iter().any(|d| lease.matches(d))
            && lease.routes().all(|route| {
                !self.dns.contains(&route.destination)
                    && self.routes.contains(&route)
                    && !self
                        .routes
                        .iter()
                        .any(|other| *other != route && other.intersects(route.destination, 32))
            })
    }
}
pub(super) trait Probe: Send {
    fn inventory(&self) -> Result<Inventory>;
    fn wait_for(&self, alias: &str) -> Result<u64>;
    fn add(&self, route: Route) -> Result<()>;
    fn remove(&self, route: Route) -> Result<()>;
    fn clear_address(&self, luid: u64) -> Result<()>;
}
pub struct Windows;
#[cfg(not(windows))]
impl Probe for Windows {
    fn inventory(&self) -> Result<Inventory> {
        Err(BUSY)
    }
    fn wait_for(&self, _: &str) -> Result<u64> {
        Err(BUSY)
    }
    fn add(&self, _: Route) -> Result<()> {
        Err(BUSY)
    }
    fn remove(&self, _: Route) -> Result<()> {
        Err(BUSY)
    }
    fn clear_address(&self, _: u64) -> Result<()> {
        Err(BUSY)
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TunLease {
    alias: String,
    luid: Option<u64>,
    pid: Option<u32>,
    started_at: i64,
    targets: Vec<Ipv4Addr>,
    metric: u32,
    managed: bool,
}
impl TunLease {
    pub fn validate(&self) -> Result<()> {
        let id = self.alias.strip_prefix("Astelume-").ok_or(FOREIGN)?;
        if id.len() != 16
            || !id.bytes().all(|b| b.is_ascii_hexdigit())
            || !(12000..=15999).contains(&self.metric)
            || self.started_at <= 0
            || self.luid == Some(0)
            || self.pid == Some(0)
            || (self.managed && (self.luid.is_none() || self.pid.is_none()))
            || self.targets.is_empty()
            || self.targets.len() > 32
            || self.targets.windows(2).any(|pair| pair[0] >= pair[1])
            || !self.targets.iter().all(|v| public_ip((*v).into()))
        {
            return Err(FOREIGN);
        }
        Ok(())
    }
    fn matches(&self, d: &Device) -> bool {
        d.name == self.alias && d.addresses == [ADDRESS] && self.luid.is_none_or(|id| id == d.luid)
    }
    fn routes(&self) -> impl Iterator<Item = Route> + '_ {
        self.targets.iter().map(|ip| Route {
            destination: *ip,
            prefix: 32,
            luid: self.luid.unwrap_or_default(),
            metric: self.metric,
            managed: true,
        })
    }
}

pub fn status(
    probe: &impl Probe,
    recovery: &RecoveryManager,
    running: bool,
    system: &str,
) -> Capability {
    let (Ok(inv), Ok(lease)) = (probe.inventory(), recovery.tun()) else {
        return Capability::new(State::Degraded, BUSY);
    };
    let conflicts = inv.conflicts(lease.as_ref());
    let mut result = if let Some(l) = &lease {
        let valid = running && l.managed && inv.verifies(l);
        if valid && conflicts.is_empty() && system == "unmanaged" {
            Capability::new(
                State::Running,
                "仅托管已确认目标的 IPv4 路由，停止内核后释放",
            )
        } else {
            Capability::new(
                State::Degraded,
                "存在待恢复或已变化的 TUN 租约，请检查权限与路由后执行紧急恢复",
            )
        }
    } else if running {
        Capability::new(State::Degraded, FOREIGN)
    } else if !inv.elevated {
        Capability::new(
            State::PermissionRequired,
            "请自行核验内核来源并以管理员身份启动。应用不会请求 UAC 或安装驱动",
        )
    } else if !conflicts.is_empty() {
        Capability::new(
            State::Degraded,
            "请保留远控通道，改用本地混合端口。排除 100.64.0.0/10 后仍需先解除 VPN 冲突",
        )
    } else if system != "unmanaged" {
        Capability::new(State::Degraded, MUTEX)
    } else if !inv.driver {
        Capability::new(
            State::NotInstalled,
            "未发现已安装的 Wintun 驱动，请核对受信来源与版本",
        )
    } else {
        Capability::new(
            State::Available,
            "独立启动，限指定公网 IPv4 的 TCP 流量。保留系统 DNS，目标 UDP 会被拒绝",
        )
    };
    result.conflicts = conflicts;
    result.destinations = lease.map(|l| l.targets).unwrap_or_default();
    result
}

/// Cleanup is idempotent. An alias or LUID reused by a different adapter
/// is never authority to delete a route. Never force-delete another device.
pub fn recover(probe: &impl Probe, recovery: &mut RecoveryManager) -> Result<()> {
    let Some(l) = recovery.tun()? else {
        return Ok(());
    };
    let inv = probe.inventory()?;
    let mut devices = inv
        .devices
        .iter()
        .filter(|d| d.name == l.alias || l.luid == Some(d.luid));
    if let Some(d) = devices.next() {
        // An already cleared address can be retried only on the recorded
        // interface. A replacement address, alias collision or LUID reuse
        // cannot authorize any write, even if some metrics still match.
        let cleared = d.name == l.alias && l.luid == Some(d.luid) && d.addresses.is_empty();
        if devices.next().is_some() || (!l.matches(d) && !cleared) {
            return Err(FOREIGN);
        }
        if l.routes().any(|route| {
            inv.routes
                .iter()
                .any(|r| r.luid == route.luid && r.destination == route.destination && *r != route)
        }) {
            return Err(FOREIGN);
        }
        for route in l.routes().filter(|r| inv.routes.contains(r)) {
            probe.remove(route)?;
        }
        if !cleared {
            probe.clear_address(d.luid)?;
        }
    }
    let after = probe.inventory()?;
    if after.devices.iter().any(|d| l.matches(d)) || l.routes().any(|r| after.routes.contains(&r)) {
        return Err(BUSY);
    }
    recovery.write_tun(None)?;
    recovery.record("tun-restored");
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    targets: Vec<Ipv4Addr>,
    revision: String,
    confirm: bool,
}

fn configure(kind: CoreKind, cfg: &mut Value, alias: &str) -> Result<()> {
    match kind {
        CoreKind::SingBox => cfg["inbounds"].as_array_mut().ok_or(STALE)?.push(json!({
            "type":"tun","tag":"controlled-tun","interface_name":alias,"address":["198.18.0.1/30"],
            "stack":"system","auto_route":false,"strict_route":false,"dns_mode":"disabled"
        })),
        CoreKind::Mihomo => {
            cfg["tun"] = json!({"enable":true,"device":alias,"stack":"system","auto-route":false,
                "auto-detect-interface":false,"dns-mode":"disabled","dns-hijack":[],"inet6-address":[]});
            cfg["dns"] = json!({"enable":false,"fake-ip-range":"198.18.0.1/30"});
        }
    }
    Ok(())
}
pub struct Launch<'a> {
    pub core: &'a dyn ProxyCoreAdapter,
    pub plan: Plan,
    pub cfg: Value,
    pub request: Request,
}
pub fn start<R: Registry>(
    probe: &impl Probe,
    system: &mut SystemProxyManager<R>,
    supervisor: &mut CoreSupervisor,
    launch: Launch<'_>,
) -> Result<()> {
    let Launch {
        core,
        plan,
        mut cfg,
        request,
    } = launch;
    let owner = system.status();
    if supervisor.plan().is_some() || owner.state != "unmanaged" || system.recovery.tun()?.is_some()
    {
        return Err(MUTEX);
    }
    if !request.confirm || owner.revision != request.revision {
        return Err(STALE);
    }
    let available = status(probe, &system.recovery, false, owner.state);
    if available.state != State::Available {
        return Err(available.guidance);
    }
    let inv = probe.inventory()?;
    let hops = cfg[if core.kind() == CoreKind::Mihomo {
        "proxies"
    } else {
        "outbounds"
    }]
    .as_array()
    .filter(|a| a.len() == 2)
    .ok_or(STALE)?;
    let hops = hops
        .iter()
        .map(|v| {
            v["server"]
                .as_str()
                .and_then(|s| s.parse::<Ipv4Addr>().ok())
                .ok_or(STALE)
        })
        .collect::<Result<Vec<_>>>()?;
    let mut targets = request.targets;
    targets.sort_unstable();
    if targets.is_empty()
        || targets.len() > 32
        || targets.windows(2).any(|v| v[0] == v[1])
        || targets.iter().any(|t| !inv.allows(*t) || hops.contains(t))
    {
        return Err(INVALID);
    }
    let id = uuid::Uuid::new_v4();
    let mut lease = TunLease {
        alias: format!("Astelume-{}", &id.simple().to_string()[..16]),
        luid: None,
        pid: None,
        started_at: chrono::Utc::now().timestamp_millis(),
        targets,
        metric: 12000 + (id.as_u128() % 4000) as u32,
        managed: false,
    };
    configure(core.kind(), &mut cfg, &lease.alias)?;
    system.recovery.write_tun(Some(&lease))?;
    system.recovery.record("tun-prepared");
    let apply = || -> Result<()> {
        supervisor.start(core, plan, cfg)?;
        let (pid, started) = supervisor.identity().ok_or(BUSY)?;
        lease.pid = Some(pid);
        lease.started_at = started;
        lease.luid = Some(probe.wait_for(&lease.alias)?);
        let current = probe.inventory()?;
        if !current.elevated
            || !current.driver
            || !current.conflicts(Some(&lease)).is_empty()
            || !current.devices.iter().any(|d| lease.matches(d))
            || lease.targets.iter().any(|t| !current.allows(*t))
            || system.status().revision != request.revision
        {
            return Err(STALE);
        }
        system.recovery.write_tun(Some(&lease))?;
        for route in lease.routes() {
            probe.add(route)?;
        }
        let after = probe.inventory()?;
        if !supervisor.healthy()
            || system.status().revision != request.revision
            || !after.verifies(&lease)
            || !after.conflicts(Some(&lease)).is_empty()
        {
            return Err(BUSY);
        }
        lease.managed = true;
        system.recovery.write_tun(Some(&lease))?;
        system.recovery.record("tun-running");
        Ok(())
    };
    if let Err(error) = apply() {
        supervisor.stop();
        system.recovery.record("tun-start-failed");
        recover(probe, &mut system.recovery)?;
        return Err(error);
    }
    Ok(())
}
