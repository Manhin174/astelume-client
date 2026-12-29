mod chain;
mod core;
mod diagnostics;
mod ports;
mod recovery;
#[cfg(test)]
mod recovery_tests;
mod relay;
pub(crate) mod routing;
mod subscription;
mod supervisor;
mod system_proxy;
mod tun;

use self::core::{CoreKind, CoreSet, Installed};
use crate::backups::Result;
use chain::{Landing, Plan};
use routing::{NetworkPurpose, NetworkRoute};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use subscription::{Catalogue, Node, Report};
use supervisor::CoreSupervisor;
use system_proxy::{Ownership, SystemProxyManager, WinRegistry};

type Shared = Arc<Mutex<Runtime>>;
const BUSY: &str = "网络服务忙，请稍后重试";
const STALE: &str = "网络设置已变更，请刷新后重试";
pub struct Network(Result<Shared>);
struct Runtime {
    dir: PathBuf,
    cores: CoreSet,
    degraded: bool,
    supervisor: CoreSupervisor,
    system: SystemProxyManager<WinRegistry>,
    nodes: Catalogue,
    landing: Option<Node>,
    report: Option<Report>,
    epoch: u64,
    exiting: bool,
    inference: NetworkRoute,
    outbound: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    privileges: tun::Privileges,
    selected: Option<CoreKind>,
    core: Option<Installed>,
    adapters: [self::core::AdapterInfo; 2],
    degraded: bool,
    pid: Option<u32>,
    running: Option<Plan>,
    ownership: Ownership,
    nodes: Vec<Node>,
    landing: Option<Node>,
    report: Option<Report>,
    inference: NetworkRoute,
    outbound: Option<String>,
}
impl Runtime {
    fn proxy_target(supervisor: &mut CoreSupervisor) -> Result<(u32, i64, u16)> {
        if supervisor.tun_active() {
            return Err("系统代理与 TUN 不能同时托管");
        }
        if !supervisor.healthy() {
            return Err("内核未运行，不能接管系统代理");
        }
        let (pid, started) = supervisor.proxy_owner().ok_or(STALE)?;
        let port = supervisor.plan().ok_or(STALE)?.mixed_port;
        Ok((pid, started, port))
    }
    fn enable(&mut self, revision: &str, takeover: bool) -> Result<()> {
        let (pid, started, port) = Self::proxy_target(&mut self.supervisor)?;
        self.system.acquire(pid, started, port, revision, takeover)
    }
    fn tick(&mut self) {
        let crashed = self.supervisor.poll_crashed();
        let tun_changed = self.supervisor.tun_active() && {
            let state = self.system.status().state;
            tun::status(&tun::Windows, &self.system.recovery, true, state).state
                != tun::State::Running
        };
        if crashed || tun_changed {
            self.epoch += 1;
            self.supervisor.stop();
            self.degraded = true;
            let _ = tun::recover(&tun::Windows, &mut self.system.recovery);
            self.system.recovery.record("core-crash");
            let _ = self.system.recover("crash-restored");
        }
    }
    fn status(&mut self) -> Status {
        self.tick();
        let active = self.cores.active();
        let core = active.ok().flatten().map(|c| c.installed.clone());
        let ownership = self.system.status();
        let privileges = tun::capabilities(Some(tun::status(
            &tun::Windows,
            &self.system.recovery,
            self.supervisor.tun_active(),
            ownership.state,
        )));
        Status {
            privileges,
            selected: self.cores.selected,
            adapters: self.cores.adapters(),
            core,
            degraded: self.degraded || active.is_err(),
            pid: self.supervisor.identity().map(|p| p.0),
            running: self.supervisor.plan().cloned(),
            ownership,
            nodes: self.nodes.values().map(|c| c.node.clone()).collect(),
            landing: self.landing.clone(),
            report: self.report.clone(),
            inference: self.inference,
            outbound: self.outbound.clone(),
        }
    }
    fn stop(&mut self, event: &'static str) -> Result<()> {
        self.epoch += 1;
        if self.supervisor.tun_active() {
            self.supervisor.stop();
        }
        let tun_result = tun::recover(&tun::Windows, &mut self.system.recovery);
        self.system.recover(event)?;
        self.supervisor.stop();
        tun_result
    }
}
impl Network {
    pub fn open(dir: PathBuf) -> Self {
        if !cfg!(windows) {
            return Self(Err("此平台不支持 Windows 网络托管"));
        }
        let recovery = match recovery::RecoveryManager::open(&dir) {
            Ok(v) => v,
            Err(e) => return Self(Err(e)),
        };
        let mut system = SystemProxyManager::new(WinRegistry, recovery);
        // A file lock, not a PID guess, proves that no live owner holds the lease.
        if tun::recover(&tun::Windows, &mut system.recovery).is_err() {
            system.recovery.record("tun-recovery-pending");
        }
        let _ = system.recover("startup-restored");
        let cores = CoreSet::open(&dir);
        let shared = Arc::new(Mutex::new(Runtime {
            dir,
            degraded: false,
            cores,
            supervisor: CoreSupervisor::default(),
            system,
            nodes: Catalogue::new(),
            landing: None,
            report: None,
            epoch: 0,
            exiting: false,
            inference: NetworkRoute::Direct,
            outbound: None,
        }));
        let monitor = Arc::downgrade(&shared);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some(shared) = monitor.upgrade() else {
                break;
            };
            if let Ok(mut state) = shared.lock() {
                state.tick();
                state.system.monitor();
            };
        });
        Self(Ok(shared))
    }
    fn shared(&self) -> Result<Shared> {
        self.0.clone()
    }
    pub(crate) fn check_local_diagnostic(&self, port: u16) -> Result<()> {
        if cfg!(windows)
            && self
                .shared()?
                .try_lock()
                .map_err(|_| BUSY)?
                .supervisor
                .reserves(port)
        {
            return Err(routing::REFUSED);
        }
        Ok(())
    }
    pub fn shutdown(&self) -> Result<()> {
        if let Ok(s) = &self.0 {
            let mut rt = s.lock().map_err(|_| BUSY)?;
            if !rt.exiting {
                rt.stop("app-exit")?;
                rt.exiting = true;
            }
        }
        Ok(())
    }
    #[cfg(desktop)]
    pub fn toggle_system_proxy(&self) -> Result<bool> {
        let shared = self.shared()?;
        let mut rt = shared.lock().map_err(|_| BUSY)?;
        if rt.exiting {
            return Err(BUSY);
        }
        rt.tick();
        let Runtime {
            ref mut supervisor,
            ref mut system,
            degraded,
            ..
        } = *rt;
        system.toggle_owned(|| {
            if degraded {
                return Err(STALE);
            }
            Runtime::proxy_target(supervisor)
        })
    }
}
async fn run<T: Send + 'static>(
    shared: Shared,
    operation: impl FnOnce(&mut Runtime) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut rt = shared.lock().map_err(|_| BUSY)?;
        if rt.exiting {
            return Err(BUSY);
        }
        rt.tick();
        operation(&mut rt)
    })
    .await
    .map_err(|_| BUSY)?
}

#[tauri::command]
pub async fn astelume_network_capabilities(
    state: tauri::State<'_, Network>,
) -> Result<tun::Privileges> {
    let Ok(shared) = state.shared() else {
        return Ok(tun::capabilities(None));
    };
    run(shared, |rt| {
        let system = rt.system.status().state;
        Ok(tun::capabilities(Some(tun::status(
            &tun::Windows,
            &rt.system.recovery,
            rt.supervisor.tun_active(),
            system,
        ))))
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_status(
    state: tauri::State<'_, Network>,
    refresh_landing: Option<bool>,
) -> Result<Status> {
    run(state.shared()?, move |rt| {
        let mut status = rt.status();
        if refresh_landing.unwrap_or(true) {
            match Landing::load() {
                Ok(value) => {
                    rt.landing = value.map(|c| c.node);
                    status.landing = rt.landing.clone();
                }
                Err(_) => {
                    status.degraded = true;
                    status.landing = None;
                    rt.landing = None;
                }
            }
        }
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_sync(
    state: tauri::State<'_, Network>,
    external: Option<String>,
) -> Result<Status> {
    let shared = state.shared()?;
    let epoch = run(shared.clone(), |rt| {
        rt.epoch += 1;
        Ok(rt.epoch)
    })
    .await?;
    let url = match external {
        Some(raw) => routing::public_url(&raw)?,
        None => crate::xboard::subscription().await?,
    };
    let (nodes, report) = subscription::download(url).await?;
    run(shared, move |rt| {
        if epoch != rt.epoch {
            return Err(STALE);
        }
        rt.nodes = nodes;
        rt.report = Some(report);
        Ok(rt.status())
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_landing(
    state: tauri::State<'_, Network>,
    profile: Option<Landing>,
) -> Result<Status> {
    run(state.shared()?, move |rt| {
        if rt.supervisor.plan().is_some() {
            return Err("停止内核后才能更改落地凭据");
        }
        rt.landing = Landing::store(profile)?;
        rt.epoch += 1;
        Ok(rt.status())
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_install(
    app: tauri::AppHandle,
    state: tauri::State<'_, Network>,
    sha256: String,
) -> Result<Status> {
    use tauri_plugin_dialog::DialogExt;
    let shared = state.shared()?;
    // Only an OS picker can supply a path. IPC cannot nominate an executable.
    let (epoch, kind) = run(shared.clone(), |rt| {
        if rt.supervisor.plan().is_some() {
            return Err("更新内核前请先停止当前进程");
        }
        Ok((rt.epoch, rt.cores.selected.ok_or("请先选择内核")?))
    })
    .await?;
    let path = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(format!("选择已核对来源的 {} Windows 内核", kind.name()))
            .add_filter(kind.name(), &["exe"])
            .blocking_pick_file()
            .and_then(|p| p.into_path().ok())
    })
    .await
    .map_err(|_| BUSY)?
    .ok_or("已取消选择")?;
    run(shared, move |rt| {
        if rt.epoch != epoch {
            return Err(STALE);
        }
        if rt.supervisor.plan().is_some() {
            return Err("更新内核前请先停止当前进程");
        }
        rt.cores.install(&rt.dir, &path, sha256)?;
        rt.degraded = false;
        rt.epoch += 1;
        Ok(rt.status())
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_apply(
    state: tauri::State<'_, Network>,
    plan: Plan,
    reload: bool,
    tun: Option<tun::Request>,
) -> Result<Status> {
    let shared = state.shared()?;
    let id = plan.front_id.clone();
    let (front, landing, epoch, kind) = run(shared.clone(), move |rt| {
        let front = rt
            .nodes
            .get(&id)
            .cloned()
            .ok_or("请先同步订阅并选择前置节点")?;
        let landing = Landing::load()?.ok_or("请先保存落地代理")?;
        Ok((
            front,
            landing,
            rt.epoch,
            rt.cores.selected.ok_or("请先选择内核")?,
        ))
    })
    .await?;
    let cfg = chain::pinned_config(kind, &plan, front, landing).await?;
    run(shared, move |rt| {
        if epoch != rt.epoch {
            return Err(STALE);
        }
        let core = rt.cores.active()?.ok_or("请先安装所选内核")?.adapter();
        rt.epoch += 1;
        if let Some(request) = tun {
            if reload {
                return Err("TUN 需要单独停机启动");
            }
            tun::start(
                &tun::Windows,
                &mut rt.system,
                &mut rt.supervisor,
                tun::Launch {
                    core: core.as_ref(),
                    plan,
                    cfg,
                    request,
                },
            )?;
        } else if rt.system.recovery.tun()?.is_some() || rt.supervisor.tun_active() {
            return Err("请先停止 TUN 并检查租约");
        } else if reload {
            if let Err(err) = rt.supervisor.reload(core.as_ref(), plan, cfg) {
                if rt.supervisor.plan().is_none() {
                    rt.degraded = true;
                    let _ = rt.system.recover("reload-failure-restored");
                }
                return Err(err);
            }
        } else {
            rt.supervisor.start(core.as_ref(), plan, cfg)?;
        }
        rt.degraded = false;
        Ok(rt.status())
    })
    .await
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Action {
    SelectCore {
        kind: CoreKind,
    },
    Stop,
    Emergency,
    Release,
    ForgetNodes,
    Enable {
        revision: String,
        takeover: bool,
    },
    Relinquish {
        revision: String,
    },
    DisableEndpoint {
        revision: String,
    },
    Inference {
        route: NetworkRoute,
        outbound: Option<String>,
    },
}
#[tauri::command]
pub async fn astelume_network_manage(
    state: tauri::State<'_, Network>,
    request: Action,
) -> Result<Status> {
    run(state.shared()?, move |rt| {
        match request {
            Action::SelectCore { kind } => {
                if rt.supervisor.plan().is_some()
                    || rt.system.recovery.read()?.is_some()
                    || rt.system.recovery.tun()?.is_some()
                {
                    return Err("请先停止内核并解除托管，再切换内核");
                }
                rt.cores.select(&rt.dir, kind)?;
                rt.epoch += 1;
                rt.degraded = false;
            }
            Action::Stop => rt.stop("stopped")?,
            Action::Emergency => rt.stop("emergency-restored")?,
            Action::Release => rt.system.recover("released")?,
            Action::Relinquish { revision } => rt.system.relinquish(&revision)?,
            Action::DisableEndpoint { revision } => rt.system.disable_endpoint(&revision)?,
            Action::ForgetNodes => {
                rt.nodes.clear();
                rt.report = None;
                rt.epoch += 1;
            }
            Action::Enable { revision, takeover } => rt.enable(&revision, takeover)?,
            Action::Inference { route, outbound } => {
                let healthy = rt.supervisor.healthy();
                let active = rt
                    .supervisor
                    .plan()
                    .filter(|_| healthy)
                    .map(|p| (p.landing_id.as_str(), p.mixed_port));
                routing::check(
                    NetworkPurpose::GatewayInference,
                    route,
                    active,
                    outbound.as_deref(),
                )?;
                rt.inference = route;
                rt.outbound = outbound;
            }
        }
        Ok(rt.status())
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_route(
    state: tauri::State<'_, Network>,
    purpose: NetworkPurpose,
    route: NetworkRoute,
    outbound_id: Option<String>,
    host: String,
    port: u16,
) -> Result<Option<u16>> {
    if !matches!(
        purpose,
        NetworkPurpose::GatewayInference
            | NetworkPurpose::GatewayAccount
            | NetworkPurpose::WorkspaceSync
            | NetworkPurpose::Diagnostic
    ) {
        return Err(routing::REFUSED);
    }
    let Ok(shared) = state.shared() else {
        return routing::check(purpose, route, None, outbound_id.as_deref());
    };
    run(shared, move |rt| {
        let (route, id) = if purpose == NetworkPurpose::GatewayInference
            && route == NetworkRoute::Direct
            && outbound_id.is_none()
        {
            (rt.inference, rt.outbound.as_deref())
        } else {
            (route, outbound_id.as_deref())
        };
        let healthy = rt.supervisor.healthy();
        let current = rt
            .supervisor
            .plan()
            .map(|p| (p.landing_id.as_str(), p.mixed_port));
        if (rt.supervisor.reserves(port) || route != NetworkRoute::Direct)
            && routing::check_host(&host).is_err()
        {
            return Err(routing::REFUSED);
        }
        routing::check(purpose, route, current.filter(|_| healthy), id)
    })
    .await
}

#[tauri::command]
pub async fn astelume_network_diagnose(
    state: tauri::State<'_, Network>,
    target: String,
) -> Result<diagnostics::Comparison> {
    let port = run(state.shared()?, |rt| {
        if rt.supervisor.plan().is_some() && !rt.supervisor.healthy() {
            return Err("内核端口当前不可用");
        }
        Ok(rt.supervisor.plan().map(|p| p.mixed_port))
    })
    .await?;
    diagnostics::compare(port, &target).await
}
