use super::*;
use crate::network::{supervisor::fixtures::FakeCore, system_proxy::Snapshot};
use std::{cell::RefCell, net::TcpListener};

#[derive(Default)]
struct RegistryFixture(Snapshot);
impl Registry for RegistryFixture {
    fn read(&self) -> Result<Snapshot> {
        Ok(self.0.clone())
    }
    fn change_one(&mut self, _: &Snapshot, _: &Snapshot) -> Result<()> {
        panic!("TUN must not edit system proxy")
    }
    fn refresh(&mut self) -> Result<()> {
        panic!("TUN must not edit system proxy")
    }
}
struct Fixture {
    data: RefCell<Inventory>,
    fail_after: Option<usize>,
    no_adapter: bool,
}
impl Probe for Fixture {
    fn inventory(&self) -> Result<Inventory> {
        Ok(self.data.borrow().clone())
    }
    fn wait_for(&self, alias: &str) -> Result<u64> {
        if self.no_adapter {
            return Err(BUSY);
        }
        self.data.borrow_mut().devices.push(Device {
            name: alias.into(),
            luid: 42,
            addresses: vec![ADDRESS],
            tunnel: true,
            ..Default::default()
        });
        Ok(42)
    }
    fn add(&self, r: Route) -> Result<()> {
        let mut data = self.data.borrow_mut();
        if self.fail_after == Some(data.routes.len()) {
            return Err(BUSY);
        }
        data.routes.push(r);
        Ok(())
    }
    fn remove(&self, r: Route) -> Result<()> {
        self.data.borrow_mut().routes.retain(|x| *x != r);
        Ok(())
    }
    fn clear_address(&self, luid: u64) -> Result<()> {
        self.data.borrow_mut().devices.retain(|d| d.luid != luid);
        Ok(())
    }
}
type System = SystemProxyManager<RegistryFixture>;
fn fixture() -> (tempfile::TempDir, System, Fixture, CoreSupervisor, FakeCore) {
    let dir = tempfile::tempdir().unwrap();
    let system = SystemProxyManager::new(
        RegistryFixture::default(),
        RecoveryManager::open(dir.path()).unwrap(),
    );
    let mock = Fixture {
        data: RefCell::new(Inventory {
            driver: true,
            elevated: true,
            ..Default::default()
        }),
        fail_after: None,
        no_adapter: false,
    };
    (
        dir,
        system,
        mock,
        CoreSupervisor::default(),
        FakeCore::default(),
    )
}
fn launch(core: &FakeCore) -> Launch<'_> {
    let port = TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    Launch {
        core,
        plan: Plan {
            front_id: "node-a".into(),
            landing_id: "exit-b".into(),
            mixed_port: port,
        },
        cfg: json!({"proxies":[{"server":"1.1.1.1"},{"server":"8.8.8.8"}]}),
        request: Request {
            confirm: true,
            targets: vec!["9.9.9.9".parse().unwrap(), "1.0.0.1".parse().unwrap()],
            revision: Snapshot::default().revision(),
        },
    }
}
#[test]
fn preflight_blocks_unprivileged_missing_driver_and_existing_proxy() {
    let (_dir, mut system, mock, mut s, core) = fixture();
    mock.data.borrow_mut().elevated = false;
    assert_eq!(
        status(&mock, &system.recovery, false, "unmanaged").state,
        State::PermissionRequired
    );
    assert!(start(&mock, &mut system, &mut s, launch(&core)).is_err());
    mock.data.borrow_mut().elevated = true;
    mock.data.borrow_mut().driver = false;
    assert_eq!(
        status(&mock, &system.recovery, false, "unmanaged").state,
        State::NotInstalled
    );
    assert!(start(&mock, &mut system, &mut s, launch(&core)).is_err());
    mock.data.borrow_mut().driver = true;
    system.registry.0.enabled = Some(1);
    assert_eq!(start(&mock, &mut system, &mut s, launch(&core)), Err(MUTEX));
    assert!(s.plan().is_none() && system.recovery.tun().unwrap().is_none());
}
#[test]
fn blocks_cgnat_virtual_adapters_and_split_default_routes() {
    let (_dir, mut system, mock, mut s, core) = fixture();
    for name in [
        "Tailscale",
        "WireGuard Tunnel",
        "OpenVPN",
        "wintun",
        "TAP-Windows",
        "tun",
    ] {
        mock.data.borrow_mut().devices = vec![Device {
            name: name.into(),
            ..Default::default()
        }];
        assert_eq!(
            status(&mock, &system.recovery, false, "unmanaged").state,
            State::Degraded
        );
        assert!(start(&mock, &mut system, &mut s, launch(&core)).is_err());
    }
    for ip in ["100.64.0.1", "100.127.255.254"] {
        mock.data.borrow_mut().devices = vec![Device {
            addresses: vec![ip.parse().unwrap()],
            ..Default::default()
        }];
        assert!(start(&mock, &mut system, &mut s, launch(&core)).is_err());
    }
    mock.data.borrow_mut().devices.clear();
    for (ip, prefix) in [("100.64.0.0", 10), ("128.0.0.0", 1)] {
        mock.data.borrow_mut().routes = vec![Route {
            destination: ip.parse().unwrap(),
            prefix,
            luid: 1,
            metric: 20,
            managed: false,
        }];
        assert!(start(&mock, &mut system, &mut s, launch(&core)).is_err());
    }
    assert!(!cgnat("100.128.0.1".parse().unwrap()));
    assert!(system.recovery.tun().unwrap().is_none());
}
#[test]
fn requires_confirmation_and_rejects_dns_hops_private_and_duplicate_routes() {
    let (_dir, mut system, mock, mut s, core) = fixture();
    let mut req = launch(&core);
    req.request.confirm = false;
    assert!(start(&mock, &mut system, &mut s, req).is_err());
    mock.data.borrow_mut().dns = vec!["8.8.4.4".parse().unwrap()];
    for ip in [
        "8.8.4.4",
        "8.8.8.8",
        "100.100.100.100",
        "127.0.0.1",
        "9.9.9.9",
        "1.1.1.1",
        "10.2.3.4",
    ] {
        let mut req = launch(&core);
        req.request.targets.push(ip.parse().unwrap());
        assert_eq!(start(&mock, &mut system, &mut s, req), Err(INVALID));
    }
}
#[test]
fn partial_route_or_missing_device_failure_kills_child_and_rolls_back() {
    for no_adapter in [false, true] {
        let (_dir, mut system, mut mock, mut s, core) = fixture();
        mock.no_adapter = no_adapter;
        mock.fail_after = Some(1);
        assert!(start(&mock, &mut system, &mut s, launch(&core)).is_err());
        assert!(mock.data.borrow().routes.is_empty() && mock.data.borrow().devices.is_empty());
        assert!(system.recovery.tun().unwrap().is_none());
        assert!(core.0.lock().unwrap().killed);
    }
}
#[test]
fn hard_kill_restart_authenticates_and_releases_only_owned_routes() {
    let (dir, mut system, mock, mut s, core) = fixture();
    start(&mock, &mut system, &mut s, launch(&core)).unwrap();
    assert!(s.tun_active());
    assert_eq!(
        status(&mock, &system.recovery, true, "unmanaged").state,
        State::Running
    );
    assert!(system
        .acquire(42, 20, 7890, &Snapshot::default().revision(), false)
        .is_err());
    assert!(s.reload(&core, launch(&core).plan, json!({})).is_err());
    drop((s, system));
    let mut restart = RecoveryManager::open(dir.path()).unwrap();
    let other = Route {
        destination: "9.9.9.9".parse().unwrap(),
        prefix: 32,
        luid: 80,
        metric: 7,
        managed: false,
    };
    mock.data.borrow_mut().routes.push(other);
    recover(&mock, &mut restart).unwrap();
    recover(&mock, &mut restart).unwrap();
    assert_eq!(mock.data.borrow().routes, [other]);
    assert!(mock.data.borrow().devices.is_empty() && restart.tun().unwrap().is_none());
}
#[test]
fn crash_and_tamper_or_foreign_edit_never_delete_an_unowned_route() {
    let (dir, mut system, mock, mut s, core) = fixture();
    start(&mock, &mut system, &mut s, launch(&core)).unwrap();
    core.0.lock().unwrap().dead = true;
    assert!(s.poll_crashed());
    let file = dir.path().join("tun-lease.json");
    let bytes = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, bytes.replace("9.9.9.9", "9.9.9.8")).unwrap();
    assert!(recover(&mock, &mut system.recovery).is_err());
    assert_eq!(mock.data.borrow().routes.len(), 2);
    std::fs::write(&file, &bytes).unwrap();
    let metric = mock.data.borrow().routes[0].metric;
    mock.data.borrow_mut().routes[0].metric = 1;
    assert_eq!(recover(&mock, &mut system.recovery), Err(FOREIGN));
    assert_eq!(mock.data.borrow().routes.len(), 2);
    mock.data.borrow_mut().routes[0].metric = metric;
    recover(&mock, &mut system.recovery).unwrap();
    assert!(mock.data.borrow().routes.is_empty());
}
#[test]
fn new_dns_and_foreign_routes_revoke_running_status_without_touching_the_foreign_route() {
    let (_dir, mut system, mock, mut supervisor, core) = fixture();
    start(&mock, &mut system, &mut supervisor, launch(&core)).unwrap();
    let target = mock.data.borrow().routes[0].destination;
    mock.data.borrow_mut().dns.push(target);
    assert_eq!(
        status(&mock, &system.recovery, true, "unmanaged").state,
        State::Degraded
    );
    mock.data.borrow_mut().dns.clear();
    let other = Route {
        luid: 77,
        destination: target,
        prefix: 32,
        metric: 5,
        managed: false,
    };
    mock.data.borrow_mut().routes.push(other);
    assert_eq!(
        status(&mock, &system.recovery, true, "unmanaged").state,
        State::Degraded
    );
    supervisor.stop();
    recover(&mock, &mut system.recovery).unwrap();
    assert_eq!(mock.data.borrow().routes, [other]);
}
#[test]
fn address_overlap_and_interface_reuse_cannot_authorize_recovery() {
    let (_dir, mut system, mock, mut supervisor, core) = fixture();
    mock.data.borrow_mut().routes.push(Route {
        destination: "198.18.0.2".parse().unwrap(),
        prefix: 32,
        luid: 81,
        metric: 10,
        managed: false,
    });
    assert!(start(&mock, &mut system, &mut supervisor, launch(&core)).is_err());
    mock.data.borrow_mut().routes.clear();
    start(&mock, &mut system, &mut supervisor, launch(&core)).unwrap();
    supervisor.stop();
    let original = mock.data.borrow().devices[0].clone();
    let routes = mock.data.borrow().routes.clone();
    for foreign in [
        Device {
            name: "new-owner".into(),
            ..original.clone()
        },
        Device {
            luid: 77,
            ..original.clone()
        },
        Device {
            addresses: vec!["192.168.0.7".parse().unwrap()],
            ..original.clone()
        },
        Device {
            addresses: vec![ADDRESS, "192.168.0.7".parse().unwrap()],
            ..original.clone()
        },
    ] {
        mock.data.borrow_mut().devices[0] = foreign;
        assert_eq!(recover(&mock, &mut system.recovery), Err(FOREIGN));
        assert!(system.recovery.tun().unwrap().is_some());
        assert_eq!(mock.data.borrow().routes, routes);
    }
    mock.data.borrow_mut().devices[0] = original;
    mock.data.borrow_mut().routes[1].metric = 77;
    assert_eq!(recover(&mock, &mut system.recovery), Err(FOREIGN));
    assert_eq!(mock.data.borrow().routes.len(), 2);
}
#[test]
fn no_default_route_no_dns_hijack_and_linux_capability_is_a_prerequisite_only() {
    let mut cfg = json!({"inbounds":[]});
    configure(CoreKind::SingBox, &mut cfg, "Astelume-check").unwrap();
    assert_eq!(cfg["inbounds"][0]["auto_route"], false);
    assert_eq!(cfg["inbounds"][0]["dns_mode"], "disabled");
    configure(CoreKind::Mihomo, &mut cfg, "Astelume-check").unwrap();
    assert_eq!(cfg["tun"]["auto-route"], false);
    assert_eq!(
        linux_cap(Some("CapEff:\t0000000000001000")).state,
        State::NotInstalled
    );
    assert_eq!(
        linux_cap(Some("CapEff:\t0")).state,
        State::PermissionRequired
    );
    assert_eq!(linux_cap(None).state, State::Degraded);
}
