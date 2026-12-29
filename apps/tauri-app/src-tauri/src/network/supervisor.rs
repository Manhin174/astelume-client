use super::{
    chain::Plan,
    core::{CoreKind, ProxyCoreAdapter},
    ports,
};
use crate::backups::Result;
use serde_json::{json, Value};
use std::{
    net::{Ipv4Addr, TcpListener},
    thread,
    time::{Duration, Instant},
};

pub struct Controller {
    pub port: u16,
    pub secret: String,
}
impl Controller {
    fn configure(&self, mut cfg: Value, kind: CoreKind) -> Value {
        if kind == CoreKind::SingBox {
            return cfg;
        }
        cfg["external-controller"] = json!(format!("127.0.0.1:{}", self.port));
        cfg["secret"] = json!(self.secret);
        cfg
    }
}
pub trait ManagedProcess: Send {
    fn pid(&self) -> u32;
    fn alive(&mut self) -> bool;
    fn owns(&self, port: u16) -> bool;
    fn reserves(&self, _port: u16) -> bool {
        false
    }
    fn control(&mut self, controller: &Controller, config: Option<&Value>) -> Result<()>;
}
struct Running {
    kind: CoreKind,
    tun: bool,
    process: Box<dyn ManagedProcess>,
    controller: Controller,
    plan: Plan,
    last_good: Value,
    started_at: i64,
    listener_started_at: i64,
}
impl Running {
    fn ready(&mut self) -> bool {
        self.process.alive()
            && self.process.owns(self.plan.mixed_port)
            && self.process.control(&self.controller, None).is_ok()
    }
}
#[derive(Default)]
pub struct CoreSupervisor {
    current: Option<Running>,
    failures: u8,
}
impl CoreSupervisor {
    pub fn tun_active(&self) -> bool {
        self.current.as_ref().is_some_and(|s| s.tun)
    }
    pub fn plan(&self) -> Option<&Plan> {
        self.current.as_ref().map(|s| &s.plan)
    }
    pub fn reserves(&self, port: u16) -> bool {
        self.current.as_ref().is_some_and(|s| {
            s.plan.mixed_port == port
                || (s.kind == CoreKind::Mihomo && s.controller.port == port)
                || s.process.reserves(port)
        })
    }
    pub fn identity(&self) -> Option<(u32, i64)> {
        self.current
            .as_ref()
            .map(|s| (s.process.pid(), s.started_at))
    }
    // The system proxy leases the public endpoint. A rolling sing-box
    // backend has a different PID after reload, but the relay is stable.
    pub fn proxy_owner(&self) -> Option<(u32, i64)> {
        self.current.as_ref().map(|s| {
            let pid = if s.kind == CoreKind::SingBox {
                std::process::id()
            } else {
                s.process.pid()
            };
            (pid, s.listener_started_at)
        })
    }
    pub fn start(&mut self, adapter: &dyn ProxyCoreAdapter, plan: Plan, cfg: Value) -> Result<()> {
        if self.current.is_some() {
            return Err("已有托管内核运行中");
        }
        let mixed = ports::reserve(plan.mixed_port)?;
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| "无可用本地控制端口")?;
        let controller = Controller {
            port: listener
                .local_addr()
                .map_err(|_| "本地端口读取失败")?
                .port(),
            secret: uuid::Uuid::new_v4().simple().to_string(),
        };
        let cfg = controller.configure(cfg, adapter.kind());
        adapter.validate(&cfg)?;
        drop((mixed, listener));
        let tun = cfg["tun"]["enable"] == true
            || cfg["inbounds"]
                .as_array()
                .is_some_and(|v| v.iter().any(|i| i["type"] == "tun"));
        let process = adapter.start(&cfg)?;
        let started_at = chrono::Utc::now().timestamp_millis();
        let mut session = Running {
            tun,
            kind: adapter.kind(),
            process,
            controller,
            plan,
            last_good: cfg,
            started_at,
            listener_started_at: started_at,
        };
        let deadline = Instant::now() + Duration::from_secs(8);
        while !session.ready() {
            if !session.process.alive() || Instant::now() > deadline {
                return Err("内核未能取得本地监听端口，已清理进程");
            }
            thread::sleep(Duration::from_millis(80));
        }
        self.current = Some(session);
        self.failures = 0;
        Ok(())
    }
    pub fn reload(&mut self, adapter: &dyn ProxyCoreAdapter, plan: Plan, cfg: Value) -> Result<()> {
        let session = self.current.as_mut().ok_or("请先启动内核")?;
        if session.tun {
            return Err("TUN 运行中，请先停机并释放租约");
        }
        if plan.mixed_port != session.plan.mixed_port {
            return Err("更换监听端口前请先停止内核");
        }
        if session.kind != adapter.kind() {
            return Err("禁止跨内核重载");
        }
        let next = session.controller.configure(cfg, session.kind);
        adapter.validate(&next)?;
        let applied = session
            .process
            .control(&session.controller, Some(&next))
            .is_ok();
        if !applied && session.kind == CoreKind::SingBox && session.ready() {
            return Err("sing-box 候选启动失败，已回滚并保留原进程");
        }
        if applied && session.ready() {
            if session.kind == CoreKind::SingBox {
                session.started_at = chrono::Utc::now().timestamp_millis();
            }
            session.plan = plan;
            session.last_good = next;
            return Ok(());
        }
        // A timeout is ambiguous. Reapply the last verified payload even if PUT returned no status.
        if session
            .process
            .control(&session.controller, Some(&session.last_good))
            .is_ok()
            && session.ready()
        {
            if session.kind == CoreKind::SingBox {
                session.started_at = chrono::Utc::now().timestamp_millis();
            }
            return Err("热重载失败，已回滚到上次可用配置");
        }
        self.stop();
        Err("热重载与回滚均失败，已停止内核并请求恢复系统代理")
    }
    pub fn stop(&mut self) {
        self.current = None; // RAII kill, wait and job close
        self.failures = 0;
    }
    pub fn healthy(&mut self) -> bool {
        self.current
            .as_mut()
            .is_some_and(|s| s.process.alive() && s.process.owns(s.plan.mixed_port))
    }
    pub fn poll_crashed(&mut self) -> bool {
        let Some(s) = self.current.as_mut() else {
            return false;
        };
        if s.process.alive() {
            if s.process.owns(s.plan.mixed_port) {
                self.failures = 0;
                return false;
            }
            self.failures += 1;
            if self.failures < 3 {
                return false;
            }
        }
        self.stop();
        true
    }
}
#[cfg(test)]
pub mod fixtures {
    use super::*;
    use std::sync::{Arc, Mutex};
    #[derive(Default)]
    pub struct Trace {
        pub dead: bool,
        pub bad_loads: usize,
        pub payloads: Vec<Value>,
        pub killed: bool,
    }
    #[derive(Default, Clone)]
    pub struct FakeCore(pub Arc<Mutex<Trace>>);
    impl ProxyCoreAdapter for FakeCore {
        fn kind(&self) -> CoreKind {
            CoreKind::Mihomo
        }
        fn validate(&self, config: &Value) -> Result<()> {
            if config.get("invalid").is_some() {
                return Err("invalid");
            }
            Ok(())
        }
        fn start(&self, _: &Value) -> Result<Box<dyn ManagedProcess>> {
            Ok(Box::new(FakeChild(self.clone())))
        }
    }
    struct FakeChild(FakeCore);
    impl Drop for FakeChild {
        fn drop(&mut self) {
            self.0 .0.lock().unwrap().killed = true;
        }
    }
    impl ManagedProcess for FakeChild {
        fn pid(&self) -> u32 {
            42
        }
        fn alive(&mut self) -> bool {
            !self.0 .0.lock().unwrap().dead
        }
        fn owns(&self, _: u16) -> bool {
            true
        }
        fn control(&mut self, _: &Controller, config: Option<&Value>) -> Result<()> {
            let mut log = self.0 .0.lock().unwrap();
            if let Some(cfg) = config {
                log.payloads.push(cfg.clone());
                if log.bad_loads > 0 {
                    log.bad_loads -= 1;
                    return Err("failed");
                }
            }
            Ok(())
        }
    }
    pub fn start() -> (CoreSupervisor, FakeCore, Plan) {
        let core = FakeCore::default();
        let mut supervisor = CoreSupervisor::default();
        let mixed_port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let plan = Plan {
            mixed_port,
            front_id: "node-a".into(),
            landing_id: "exit-b".into(),
        };
        supervisor
            .start(&core, plan.clone(), json!({"v":1}))
            .unwrap();
        (supervisor, core, plan)
    }
    #[test]
    fn crash_releases_handle_and_is_reported_once() {
        let (mut s, core, _) = start();
        assert!(!s.poll_crashed());
        core.0.lock().unwrap().dead = true;
        assert!(s.poll_crashed());
        assert!(!s.poll_crashed());
        assert!(core.0.lock().unwrap().killed);
        assert!(s.identity().is_none());
    }
    #[test]
    fn invalid_candidate_is_never_applied_and_timeout_rolls_back() {
        let (mut s, core, p) = start();
        assert!(s.reload(&core, p.clone(), json!({"invalid":true})).is_err());
        assert!(core.0.lock().unwrap().payloads.is_empty());
        s.reload(&core, p.clone(), json!({"v":2})).unwrap();
        core.0.lock().unwrap().bad_loads = 1;
        assert!(s.reload(&core, p.clone(), json!({"v":3})).is_err());
        assert_eq!(
            core.0
                .lock()
                .unwrap()
                .payloads
                .iter()
                .map(|v| v["v"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            [2, 3, 2]
        );
        assert!(s.healthy());
        core.0.lock().unwrap().bad_loads = 2;
        assert!(s.reload(&core, p, json!({"v":4})).is_err());
        assert!(!s.healthy());
        assert!(core.0.lock().unwrap().killed);
    }
}
