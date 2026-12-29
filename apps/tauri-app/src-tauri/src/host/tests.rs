use super::*;
use crate::wire::transport::Socket;
use std::{fs, path::Path};
include!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/test-support/compile.rs"
));
pub(super) fn fixture() -> (tempfile::TempDir, Shared, Identity) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("note.txt"), "before\n").unwrap();
    let host = restart(dir.path());
    let device = Identity::from_seed(&random::<32>().unwrap()).unwrap();
    {
        let mut h = lock(&host).unwrap();
        let code = h.issue().unwrap();
        h.pair(&device.public(), &code, "phone").unwrap();
    }
    (dir, host, device)
}
pub(super) fn restart(dir: &Path) -> Shared {
    let mut config = Config {
        listen: "127.0.0.1:8976".parse().unwrap(),
        allowed_workspaces: BTreeMap::from([("project".into(), dir.join("project"))]),
        codex: None,
        claude: None,
    };
    config.validate().unwrap();
    let store = Store::open(&dir.join("host.sqlite"), &[9; 32]).unwrap();
    Arc::new(Mutex::new(Host::new(config, store).unwrap()))
}
pub(super) fn patch() -> Submission {
    Submission {
        task_id: uuid::Uuid::new_v4().to_string(),
        workspace: "project".into(),
        path: "note.txt".into(),
        mode: Mode::WorkspaceWrite,
        agent: Agent::Local,
        description: "update one file".into(),
        replacement: Some("after\n".into()),
    }
}
pub(super) fn approve(id: &Identity, t: &Task) -> Receipt {
    let slip = t.approvals.last().unwrap();
    Receipt::issue(
        id,
        slip.approval_id.clone(),
        slip.intent_hash.clone(),
        Decision::Approve,
    )
    .unwrap()
}
#[test]
fn prior_device_grants_cannot_follow_a_reused_label_or_a_new_agent() {
    let (dir, host, _) = fixture();
    drop(host);
    let other = dir.path().join("new");
    fs::create_dir(&other).unwrap();
    for change in [true, false] {
        let mut config = Config {
            listen: "127.0.0.1:8976".parse().unwrap(),
            allowed_workspaces: BTreeMap::from([(
                "project".into(),
                if change {
                    other.clone()
                } else {
                    dir.path().join("project")
                },
            )]),
            codex: None,
            claude: None,
        };
        config.validate().unwrap();
        if !change {
            config.codex = Some(Program {
                path: dir.path().join("test.exe"),
                sha256: "0".repeat(64),
            });
        }
        let store = Store::open(&dir.path().join("host.sqlite"), &[9; 32]).unwrap();
        assert!(Host::new(config, store).is_err());
    }
    assert_eq!(
        lock(&restart(dir.path())).unwrap().devices().unwrap().len(),
        1
    );
}
#[test]
fn pairing_is_one_use_expires_and_old_keys_cannot_repair() {
    let (_tmp, host, id) = fixture();
    let mut h = lock(&host).unwrap();
    assert!(h.pairing.is_none());
    let code = h.issue().unwrap();
    h.pairing.as_mut().unwrap().expires = now();
    let other = Identity::from_seed(&random::<32>().unwrap()).unwrap();
    assert!(h.pair(&other.public(), &code, "tablet").is_err());
    let code = h.issue().unwrap();
    h.pair(&other.public(), &code, "tablet").unwrap();
    assert!(h.pair(&encode([6; 32]), &code, "another").is_err());
    h.revoke(&fingerprint(&id.public())).unwrap();
    assert!(h.active(&id.public()).is_err());
    assert!(h.active(&other.public()).is_ok());
    let code = h.issue().unwrap();
    assert!(h.pair(&id.public(), &code, "repeat").is_err());
}
#[test]
fn dropped_ack_reconciles_authoritatively_and_never_reexecutes() {
    let (tmp, host, id) = fixture();
    let public = id.public();
    let task = lock(&host).unwrap().submit(&public, patch()).unwrap();
    let receipt = approve(&id, &task);
    assert!(task.approvals[0]
        .diff
        .as_ref()
        .unwrap()
        .contains("-before\n+after"));
    let path = tmp.path().join("project/note.txt");
    assert_eq!(fs::read_to_string(&path).unwrap(), "before\n");
    let ack = dispatch(
        &host,
        &public,
        Request::Decide {
            receipt: receipt.clone(),
        },
    )
    .unwrap();
    drop(ack);
    assert_eq!(fs::read_to_string(&path).unwrap(), "after\n");
    drop(host);
    let host = restart(tmp.path());
    let done = lock(&host)
        .unwrap()
        .reconcile(&public, &receipt.approval_id)
        .unwrap();
    assert_eq!(done.approvals[0].status, Status::Completed);
    fs::write(&path, "third party change").unwrap();
    assert!(dispatch(&host, &public, Request::Decide { receipt }).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "third party change");
    let db = fs::read(tmp.path().join("host.sqlite")).unwrap();
    assert!(!String::from_utf8_lossy(&db).contains("update one file"));
}
#[test]
fn rejects_cross_workspace_changed_input_duplicate_ids_and_wrong_device() {
    let (tmp, host, id) = fixture();
    let public = id.public();
    let mut request = patch();
    request.workspace = "other".into();
    assert!(dispatch(&host, &public, Request::Submit { task: request }).is_err());
    let original = patch();
    let task = lock(&host)
        .unwrap()
        .submit(&public, original.clone())
        .unwrap();
    assert!(lock(&host).unwrap().submit(&public, original).is_err());
    let stranger = Identity::from_seed(&random::<32>().unwrap()).unwrap();
    assert!(dispatch(
        &host,
        &public,
        Request::Decide {
            receipt: approve(&stranger, &task)
        }
    )
    .is_err());
    let mut changed = approve(&id, &task);
    changed.intent_hash = hash("new patch");
    assert!(dispatch(&host, &public, Request::Decide { receipt: changed }).is_err());
    fs::write(tmp.path().join("project/note.txt"), "concurrent").unwrap();
    assert!(dispatch(
        &host,
        &public,
        Request::Decide {
            receipt: approve(&id, &task)
        }
    )
    .is_err());
    assert_eq!(
        fs::read_to_string(tmp.path().join("project/note.txt")).unwrap(),
        "concurrent"
    );
    let audit = lock(&host).unwrap().store.events(0).unwrap();
    assert!(audit.iter().any(|e| e.summary.contains("request-denied")));
}
#[test]
fn cancellation_rejection_and_read_only_are_terminal() {
    let (tmp, host, id) = fixture();
    let public = id.public();
    let mut h = lock(&host).unwrap();
    let t = h.submit(&public, patch()).unwrap();
    let slip = &t.approvals[0];
    let reject = Receipt::issue(
        &id,
        slip.approval_id.clone(),
        slip.intent_hash.clone(),
        Decision::Reject,
    )
    .unwrap();
    assert_eq!(
        h.decide(host.clone(), &public, reject).unwrap().approvals[0].status,
        Status::Rejected
    );
    assert!(h.decide(host.clone(), &public, approve(&id, &t)).is_err());
    let t = h.submit(&public, patch()).unwrap();
    h.cancel(&public, &t.task_id).unwrap();
    assert!(h.decide(host.clone(), &public, approve(&id, &t)).is_err());
    let mut read = patch();
    read.mode = Mode::ReadOnly;
    assert!(h.submit(&public, read.clone()).is_err());
    read.replacement = None;
    let t = h.submit(&public, read).unwrap();
    let result = h.decide(host.clone(), &public, approve(&id, &t)).unwrap();
    assert_eq!(result.approvals[0].status, Status::Completed);
    assert_eq!(
        fs::read_to_string(tmp.path().join("project/note.txt")).unwrap(),
        "before\n"
    );
}
#[test]
fn approved_local_test_agent_proposes_separate_patch_and_honors_cancellation() {
    let (tmp, shared, id) = fixture();
    let public = id.public();
    let exe = offline_peer(tmp.path());
    let path = tmp.path().join("project/note.txt");
    let mut submit = patch();
    submit.agent = Agent::Codex;
    submit.replacement = None;
    let initial = {
        let mut h = lock(&shared).unwrap();
        h.config.codex = Some(Program {
            sha256: hash(fs::read(&exe).unwrap()),
            path: exe.clone(),
        });
        let t = h.submit(&public, submit.clone()).unwrap();
        assert_eq!(t.approvals[0].action, "run_agent");
        assert_eq!(t.approvals[0].status, Status::Pending);
        let started = h.decide(shared.clone(), &public, approve(&id, &t)).unwrap();
        assert_eq!(started.approvals[0].status, Status::ApprovedRunning);
        assert!(h.decide(shared.clone(), &public, approve(&id, &t)).is_err());
        t
    };
    let wait_until_idle = || {
        for _ in 0..120 {
            if lock(&shared).unwrap().running.is_empty() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("offline child did not exit");
    };
    wait_until_idle();
    let mut h = lock(&shared).unwrap();
    let review = h
        .reconcile(&public, &initial.approvals[0].approval_id)
        .unwrap();
    assert_eq!(review.approvals.len(), 2);
    assert_eq!(review.approvals[0].status, Status::Completed);
    assert_eq!(review.approvals[1].action, "apply_patch");
    assert_ne!(
        review.approvals[1].intent_hash,
        initial.approvals[0].intent_hash
    );
    assert_eq!(review.approvals[1].status, Status::Pending);
    assert!(review.approvals[1]
        .diff
        .as_ref()
        .unwrap()
        .contains("+proposed"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "before\n");
    assert!(h
        .decide(shared.clone(), &public, approve(&id, &initial))
        .is_err());
    h.decide(shared.clone(), &public, approve(&id, &review))
        .unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "proposed\n");
    fs::write(&path, "before\n").unwrap();
    submit.task_id = uuid::Uuid::new_v4().to_string();
    submit.description = "cancel fixture".into();
    let t = h.submit(&public, submit.clone()).unwrap();
    h.decide(shared.clone(), &public, approve(&id, &t)).unwrap();
    drop(h);
    std::thread::sleep(Duration::from_millis(300));
    lock(&shared).unwrap().cancel(&public, &t.task_id).unwrap();
    wait_until_idle();
    let mut h = lock(&shared).unwrap();
    assert_eq!(
        h.reconcile(&public, &t.approvals[0].approval_id)
            .unwrap()
            .approvals
            .len(),
        1
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "before\n");
    submit.task_id = uuid::Uuid::new_v4().to_string();
    let t = h.submit(&public, submit).unwrap();
    // Windows may still have the cancelled fixture mapped after process exit.
    // Retry only a sharing violation; the tampering and its rejection are mandatory.
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    loop {
        match fs::write(&exe, b"changed executable") {
            Ok(()) => break,
            Err(e)
                if cfg!(windows)
                    && e.raw_os_error() == Some(32)
                    && std::time::Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => panic!("could not overwrite stopped fixture: {e}"),
        }
    }
    assert!(h.decide(shared.clone(), &public, approve(&id, &t)).is_err());
}
#[test]
fn audit_filters_sensitive_lines() {
    let multiline="line one\n-----BEGIN PRIVATE KEY-----\nsensitive material\n-----END PRIVATE KEY-----\nlast line";
    let safe = redact(multiline);
    assert!(!safe.contains("sensitive") && safe.contains("last line"));
    let (_tmp, host, _id) = fixture();
    let h = lock(&host).unwrap();
    h.store.emit("sample","audit","Authorization: Bearer sensitive\nsecret=sensitive\ntoken=sensitive\nKEY=sensitive\npassword=sensitive").unwrap();
    assert!(!h
        .store
        .events(0)
        .unwrap()
        .last()
        .unwrap()
        .summary
        .contains("sensitive"));
}
async fn open(addr: SocketAddr) -> Socket {
    let (socket, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/astelume/v1"))
        .await
        .unwrap();
    socket
}
#[tokio::test]
async fn real_loopback_handshake_stream_replay_and_live_revoke() {
    let (_dir, shared, _first) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let identity = Arc::new(Identity::from_seed(&random::<32>().unwrap()).unwrap());
    let host_key = identity.public();
    let host = shared.clone();
    let accept = tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            tokio::spawn(connection(tcp, identity.clone(), host.clone()));
        }
    });
    let device = Identity::from_seed(&random::<32>().unwrap()).unwrap();
    let code = lock(&shared).unwrap().issue().unwrap();
    let (mut socket, pin) = SessionIo::client(open(addr).await, &device, None, Some(&code))
        .await
        .unwrap();
    assert_eq!(pin, host_key);
    socket
        .send(&Request::Pair {
            label: "client".into(),
        })
        .await
        .unwrap();
    assert!(matches!(
        socket.read::<Response>().await.unwrap(),
        Response::Ok
    ));
    drop(socket);
    assert!(
        SessionIo::client(open(addr).await, &device, None, Some(&code))
            .await
            .is_err()
    );
    let (mut socket, _) = SessionIo::client(open(addr).await, &device, Some(&pin), None)
        .await
        .unwrap();
    socket
        .send(&Request::Subscribe { last_event_id: 0 })
        .await
        .unwrap();
    let Response::Events(items) = socket.read::<Response>().await.unwrap() else {
        panic!()
    };
    let seq = items.last().unwrap().seq;
    drop(socket);
    lock(&shared)
        .unwrap()
        .store
        .emit("new", "step", "one more")
        .unwrap();
    let (mut socket, _) = SessionIo::client(open(addr).await, &device, Some(&pin), None)
        .await
        .unwrap();
    socket
        .send(&Request::Subscribe { last_event_id: seq })
        .await
        .unwrap();
    let Response::Events(more) = socket.read::<Response>().await.unwrap() else {
        panic!()
    };
    assert_eq!(more.len(), 1);
    assert_eq!(more[0].seq, seq + 1);
    lock(&shared)
        .unwrap()
        .revoke(&fingerprint(&device.public()))
        .unwrap();
    assert!(timeout(Duration::from_secs(2), socket.read::<Response>())
        .await
        .unwrap()
        .is_err());
    assert!(
        SessionIo::client(open(addr).await, &device, Some(&pin), None)
            .await
            .is_err()
    );
    accept.abort();
}
