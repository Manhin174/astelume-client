//! sing-box 1.12's Clash PUT /configs acknowledges without applying a payload.
//! Keep the public loopback TCP listener, stage a checked child on a private
//! loopback port, and publish only a PID-verified, ready replacement.
use super::{
    ports,
    supervisor::{Controller, ManagedProcess},
};
use crate::backups::Result;
use serde_json::{json, Value};
use std::{
    net::{Ipv4Addr, TcpListener},
    thread,
    time::{Duration, Instant},
};
use tokio::{net::TcpStream, sync::watch};

type Start = Box<dyn Fn(&Value) -> Result<Box<dyn ManagedProcess>> + Send>;
const INVALID: &str = "sing-box 本地监听或进程校验失败";

pub struct RollingCore {
    port: u16,
    backend: u16,
    child: Box<dyn ManagedProcess>,
    launch: Start,
    target: Option<watch::Sender<(u32, u16)>>,
    worker: Option<thread::JoinHandle<()>>,
}
fn stage(cfg: &Value, launch: &Start) -> Result<(Box<dyn ManagedProcess>, u16)> {
    let mut cfg = cfg.clone();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| INVALID)?;
    let port = listener.local_addr().map_err(|_| INVALID)?.port();
    cfg["inbounds"][0]["listen_port"] = json!(port);
    drop(listener);
    let mut child = launch(&cfg)?;
    let deadline = Instant::now() + Duration::from_secs(8);
    while child.alive() && Instant::now() < deadline {
        if child.owns(port) {
            return Ok((child, port));
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(INVALID)
}
async fn serve(listener: TcpListener, mut target: watch::Receiver<(u32, u16)>) {
    let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
        return;
    };
    let capacity = std::sync::Arc::new(tokio::sync::Semaphore::new(512));
    loop {
        tokio::select! {
            biased;
            change = target.changed() => if change.is_err() { return },
            conn = listener.accept() => {
                let Ok((mut client,_)) = conn else { return };
                let Ok(permit) = capacity.clone().try_acquire_owned() else {continue};
                let (pid,port) = *target.borrow();
                tokio::spawn(async move {
                    let _permit = permit;
                    if !ports::belongs_to(pid,port) {return}
                    let Ok(Ok(mut upstream)) = tokio::time::timeout(Duration::from_secs(2),
                        TcpStream::connect((Ipv4Addr::LOCALHOST,port))).await else { return };
                    if ports::belongs_to(pid,port) {
                        let _ = tokio::io::copy_bidirectional(&mut client,&mut upstream).await;
                    }
                });
            }
        }
    }
}
impl RollingCore {
    pub fn start(
        cfg: &Value,
        start: impl Fn(&Value) -> Result<Box<dyn ManagedProcess>> + Send + 'static,
    ) -> Result<Box<dyn ManagedProcess>> {
        let port = cfg["inbounds"][0]["listen_port"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n >= 1024)
            .ok_or(INVALID)?;
        let (listener, _udp) = ports::reserve(port)?;
        listener.set_nonblocking(true).map_err(|_| INVALID)?;
        let launch: Start = Box::new(start);
        let (child, backend) = stage(cfg, &launch)?;
        let (target, rx) = watch::channel((child.pid(), backend));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| INVALID)?;
        let worker = thread::Builder::new()
            .name("mixed-loopback".into())
            .spawn(move || {
                runtime.block_on(serve(listener, rx));
            })
            .map_err(|_| INVALID)?;
        Ok(Box::new(Self {
            port,
            backend,
            child,
            launch,
            target: Some(target),
            worker: Some(worker),
        }))
    }
}
impl ManagedProcess for RollingCore {
    fn alive(&mut self) -> bool {
        self.worker.as_ref().is_some_and(|w| !w.is_finished()) && self.child.alive()
    }
    fn pid(&self) -> u32 {
        self.child.pid()
    }
    fn owns(&self, port: u16) -> bool {
        self.port == port
            && ports::belongs_to(std::process::id(), port)
            && self.child.owns(self.backend)
    }
    fn reserves(&self, port: u16) -> bool {
        port == self.backend
    }
    fn control(&mut self, _: &Controller, config: Option<&Value>) -> Result<()> {
        if let Some(cfg) = config {
            let (child, backend) = stage(cfg, &self.launch)?;
            self.target
                .as_ref()
                .ok_or(INVALID)?
                .send((child.pid(), backend))
                .map_err(|_| INVALID)?;
            self.child = child;
            self.backend = backend;
        }
        Ok(())
    }
}
impl Drop for RollingCore {
    fn drop(&mut self) {
        self.target.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
