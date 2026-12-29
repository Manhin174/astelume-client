use super::{recovery::RecoveryManager, supervisor::fixtures::start, system_proxy::*};
use crate::backups::Result;
use std::sync::{Arc, Mutex};
#[derive(Clone, Default)]
struct MockRegistry {
    data: Arc<Mutex<Snapshot>>,
    writes: usize,
    notifications: usize,
    interfere_at: usize,
    fail_at: usize,
}
impl Registry for MockRegistry {
    fn read(&self) -> Result<Snapshot> {
        Ok(self.data.lock().unwrap().clone())
    }
    fn change_one(&mut self, from: &Snapshot, to: &Snapshot) -> Result<()> {
        self.writes += 1;
        if self.writes == self.fail_at {
            return Err("registry unavailable");
        }
        let mut current = self.data.lock().unwrap();
        assert_eq!(from, &*current);
        *current = to.clone();
        if self.writes == self.interfere_at {
            current.server = Some("other.test:1234".into());
        }
        Ok(())
    }
    fn refresh(&mut self) -> Result<()> {
        self.notifications += 1;
        Ok(())
    }
}
type Manager = SystemProxyManager<MockRegistry>;
fn fixture() -> (tempfile::TempDir, Manager) {
    let dir = tempfile::tempdir().unwrap();
    let recovery = RecoveryManager::open(dir.path()).unwrap();
    (dir, Manager::new(MockRegistry::default(), recovery))
}
fn acquire(m: &mut Manager) -> Result<()> {
    let rev = m.status().revision;
    m.acquire(111, 100, 7890, &rev, false)
}
#[test]
fn restart_after_forced_exit_recovers_missing_registry_values_once() {
    let (dir, mut m) = fixture();
    acquire(&mut m).unwrap();
    let current = m.registry.read().unwrap();
    assert_eq!(current.enabled, Some(1));
    assert_eq!(m.status().state, "managed");
    let registry = m.registry.clone();
    let lease = m.recovery.read().unwrap().unwrap();
    assert_eq!(
        (lease.pid, lease.started_at, lease.endpoint.as_str()),
        (111, 100, "127.0.0.1:7890")
    );
    assert!(RecoveryManager::open(dir.path()).is_err());
    drop(m);
    let mut m = Manager::new(registry, RecoveryManager::open(dir.path()).unwrap());
    m.recover("restart").unwrap();
    assert_eq!(m.registry.read().unwrap(), Snapshot::default());
    assert_eq!(m.registry.notifications, 2);
    m.recover("restart").unwrap();
    assert_eq!(m.registry.notifications, 2);
    assert!(!dir.path().join("proxy-lease.json").exists());
    let log = std::fs::read_to_string(dir.path().join("recovery.jsonl")).unwrap();
    assert!(log.contains("restart") && !log.contains("127.0.0.1"));
}
#[test]
fn protects_external_ownership_on_enable_and_during_use() {
    let (_dir, mut m) = fixture();
    let before = m.status().revision;
    let ext = Snapshot {
        enabled: Some(1),
        server: Some("127.0.0.1:1080".into()),
        bypass: Some("custom".into()),
        pac: false,
    };
    *m.registry.data.lock().unwrap() = ext.clone();
    assert_eq!(m.status().state, "external");
    assert!(acquire(&mut m).is_err());
    assert!(m.acquire(11, 100, 7890, &before, true).is_err());
    assert_eq!(m.registry.writes, 0);
    m.acquire(11, 100, 7890, &ext.revision(), true).unwrap();
    m.recover("stop").unwrap();
    assert_eq!(m.registry.read().unwrap(), ext);
    m.acquire(22, 110, 7890, &ext.revision(), true).unwrap();
    let mut other = ext.clone();
    other.server = Some("other.test:9000".into());
    *m.registry.data.lock().unwrap() = other.clone();
    let n = m.registry.writes;
    assert!(m.recover("restart").is_err());
    assert_eq!(m.status().state, "degraded");
    assert!(m.relinquish(&before).is_err());
    m.relinquish(&other.revision()).unwrap();
    assert_eq!(m.registry.writes, n);
    assert_eq!(m.registry.read().unwrap(), other);
    assert!(m.recovery.read().unwrap().is_none());
}
#[test]
fn readback_mismatch_never_clobbers_a_competitor() {
    let (_dir, mut m) = fixture();
    m.registry.interfere_at = 1;
    assert!(acquire(&mut m).is_err());
    assert_eq!(m.registry.writes, 1);
    assert_eq!(
        m.registry.read().unwrap().server.as_deref(),
        Some("other.test:1234")
    );
    assert_eq!(m.status().state, "degraded");
}
#[test]
fn rollback_on_partial_writes() {
    for step in 1..=3 {
        let (_dir, mut m) = fixture();
        m.registry.fail_at = step;
        assert!(acquire(&mut m).is_err());
        assert_eq!(m.registry.read().unwrap(), Snapshot::default());
        assert!(m.recovery.read().unwrap().is_none());
    }
}
#[test]
fn crash_triggers_release_and_registry_notifications() {
    let (_dir, mut m) = fixture();
    let (mut supervisor, core, plan) = start();
    let rev = m.status().revision;
    let (pid, at) = supervisor.identity().unwrap();
    m.acquire(pid, at, plan.mixed_port, &rev, false).unwrap();
    core.0.lock().unwrap().dead = true;
    if supervisor.poll_crashed() {
        m.recover("core-crash").unwrap();
    }
    assert_eq!(m.registry.read().unwrap(), Snapshot::default());
    assert_eq!(m.registry.notifications, 2);
    assert_eq!(m.status().last_event.as_deref(), Some("core-crash"));
}
#[test]
fn a_second_interruption_while_unwinding_acquisition_is_recoverable() {
    let (dir, mut m) = fixture();
    let lease = super::recovery::Lease {
        pid: 111,
        started_at: 100,
        endpoint: "127.0.0.1:7890".into(),
        original: Snapshot::default(),
        phase: super::recovery::Phase::Applying,
    };
    let mut partial = lease.managed().unwrap();
    partial.enabled = None;
    *m.registry.data.lock().unwrap() = partial;
    m.recovery.write(Some(&lease)).unwrap();
    m.registry.fail_at = 2;
    assert!(m.recover("partial").is_err());
    let registry = m.registry.clone();
    drop(m);
    let mut m = Manager::new(registry, RecoveryManager::open(dir.path()).unwrap());
    m.recover("restart").unwrap();
    assert_eq!(m.registry.read().unwrap(), Snapshot::default());
    assert!(m.recovery.read().unwrap().is_none());
}
#[test]
fn bypass_conflict_only_allows_reviewed_disable_and_preserves_an_external_edit() {
    let (_dir, mut m) = fixture();
    acquire(&mut m).unwrap();
    let original = m.status().revision;
    m.registry.data.lock().unwrap().bypass = Some("user-edited".into());
    let writes = m.registry.writes;
    m.monitor();
    let status = m.status();
    assert_eq!(status.state, "degraded");
    assert!(status.can_disable && !status.can_release);
    assert!(m.recover("stop").is_err());
    assert!(m.disable_endpoint(&original).is_err());
    assert_eq!(m.registry.writes, writes);
    m.disable_endpoint(&status.revision).unwrap();
    assert_eq!(m.registry.writes, writes + 1);
    assert_eq!(m.registry.read().unwrap().enabled, Some(0));
    assert_eq!(
        m.registry.read().unwrap().bypass.as_deref(),
        Some("user-edited")
    );
    assert!(m.recovery.read().unwrap().is_none());
}
#[test]
fn ownership_conflict_survives_restart_even_if_the_managed_values_reappear() {
    let (dir, mut m) = fixture();
    acquire(&mut m).unwrap();
    let managed = m.registry.read().unwrap();
    m.registry.data.lock().unwrap().server = Some("other.test:1212".into());
    m.monitor();
    *m.registry.data.lock().unwrap() = managed.clone();
    let registry = m.registry.clone();
    drop(m);
    let mut m = Manager::new(registry, RecoveryManager::open(dir.path()).unwrap());
    let n = m.registry.writes;
    assert!(m.recover("restart").is_err());
    assert_eq!(m.registry.writes, n);
    assert_eq!(m.registry.read().unwrap(), managed);
    assert_eq!(m.status().state, "degraded");
}
#[test]
fn modified_lease_cannot_choose_a_new_restore_target() {
    let (dir, mut m) = fixture();
    acquire(&mut m).unwrap();
    let path = dir.path().join("proxy-lease.json");
    let mut data: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    data["lease"]["original"]["enabled"] = serde_json::json!(1);
    data["lease"]["original"]["server"] = serde_json::json!("other.test:3128");
    std::fs::write(&path, serde_json::to_vec(&data).unwrap()).unwrap();
    let writes = m.registry.writes;
    assert!(m.recover("restart").is_err());
    assert_eq!(m.status().state, "degraded");
    assert_eq!(m.registry.writes, writes);
}
#[test]
fn sensitive_or_corrupt_snapshots_never_trigger_writes() {
    let (dir, mut m) = fixture();
    m.registry.data.lock().unwrap().server = Some("user:private@host".into());
    assert!(acquire(&mut m).is_err());
    assert!(m.recovery.read().unwrap().is_none());
    std::fs::write(dir.path().join("proxy-lease.json"), "{}").unwrap();
    assert!(m.recover("restart").is_err());
    assert_eq!(m.status().state, "degraded");
    assert_eq!(m.registry.writes, 0);
}

#[test]
#[cfg(desktop)]
fn tray_toggle_respects_lease_and_safe_quit_restores_before_exit() {
    let (_dir, mut m) = fixture();
    let original = Snapshot {
        server: Some("proxy.test:1080".into()),
        bypass: Some("local".into()),
        ..Snapshot::default()
    };
    *m.registry.data.lock().unwrap() = original.clone();
    assert!(m.toggle_owned(|| Err("no core")).is_err());
    assert_eq!(m.registry.writes, 0);
    assert_eq!(m.toggle_owned(|| Ok((111, 100, 7890))), Ok(true));
    assert_eq!(m.status().state, "managed");
    assert_eq!(
        m.toggle_owned(|| panic!("release must not depend on the core")),
        Ok(false)
    );
    assert_eq!(m.registry.read().unwrap(), original);
    m.toggle_owned(|| Ok((111, 100, 7890))).unwrap();
    let registry = m.registry.data.clone();
    let mut exited = false;
    crate::quick_ask::safe_quit(
        || m.recover("app-exit"),
        || {
            assert_eq!(*registry.lock().unwrap(), original);
            exited = true;
        },
    )
    .unwrap();
    assert!(exited);
    assert!(m.recovery.read().unwrap().is_none());
}

#[test]
#[cfg(desktop)]
fn tray_never_takes_over_external_proxy_or_exits_on_failed_recovery() {
    let (_dir, mut m) = fixture();
    let external = Snapshot {
        enabled: Some(1),
        server: Some("proxy.test:3128".into()),
        ..Snapshot::default()
    };
    *m.registry.data.lock().unwrap() = external.clone();
    assert!(m.toggle_owned(|| panic!("external ownership")).is_err());
    assert_eq!(m.registry.writes, 0);
    *m.registry.data.lock().unwrap() = Snapshot::default();
    m.toggle_owned(|| Ok((111, 100, 7890))).unwrap();
    let writes = m.registry.writes;
    *m.registry.data.lock().unwrap() = external.clone();
    assert!(m.toggle_owned(|| panic!("ownership changed")).is_err());
    assert!(crate::quick_ask::safe_quit(
        || m.recover("app-exit"),
        || panic!("quit before recovery")
    )
    .is_err());
    assert_eq!(m.registry.writes, writes);
    assert_eq!(m.registry.read().unwrap(), external);
    assert!(m.recovery.read().unwrap().is_some());
}
