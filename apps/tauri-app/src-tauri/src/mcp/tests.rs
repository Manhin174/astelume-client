use super::*;
use std::fs;
const KEY: [u8; 32] = [17; 32];
const JSON:&[u8]=br#"{"account":"fixture-user","mcpServers":{"editor":{"command":"fixture-command","args":["--token","fixture-arg"],"env":{"API_KEY":"fixture-key","TOKEN":"fixture-token","SECRET":"fixture-secret","PASSWORD":"fixture-password","NORMAL":"fixture-field"}},"web":{"url":"https://example.test/mcp","headers":{"Authorization":"Bearer fixture-header"}},"signed":{"url":"https://example.test/mcp?sig=fixture-path"}}}"#;
fn fixture(source: Source, data: &[u8]) -> (tempfile::TempDir, McpStore, Reviewed) {
    let tmp = tempfile::tempdir().unwrap();
    let store = McpStore::new(tmp.path().join("home"), tmp.path().join("backups"));
    let path = store.home.join(source.location());
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, data).unwrap();
    let request = Reviewed {
        source,
        revision: store.scan(source).revision,
        confirmed: true,
    };
    (tmp, store, request)
}
#[test]
fn scan_is_read_only_redacts_even_unlabelled_values_and_filters_signed_urls() {
    let (_dir, store, request) = fixture(Source::Claude, JSON);
    let report = store.scan(request.source);
    assert_eq!(report.servers.len(), 3);
    let view = serde_json::to_string(&report).unwrap();
    assert!(!view.contains("fixture"));
    assert!(view.contains("API_KEY"));
    assert!(view.contains("https://example.test/mcp"));
    assert!(!store.dir.exists());
    assert!(store.target(&request, "editor", &KEY).is_err());
    assert!(store.target(&request, "signed", &KEY).is_err());
    assert!(store.target(&request, "", &KEY).is_err());
    assert!(!store.dir.exists());
    assert_eq!(
        store.target(&request, "web", &KEY).unwrap().0.as_str(),
        "https://example.test/mcp"
    );
    assert_eq!(backups::list(&store.dir).unwrap().len(), 1);
}
#[test]
fn change_and_probe_require_independent_fresh_confirmations_and_snapshot() {
    let (_dir, store, mut request) = fixture(Source::Cursor, JSON);
    let delete = || Change::Remove {
        name: "editor".to_string(),
    };
    request.confirmed = false;
    assert!(store.change(&request, delete(), &KEY).is_err());
    assert!(store.target(&request, "web", &KEY).is_err());
    assert!(!store.dir.exists());
    request.confirmed = true;
    let new = store.change(&request, delete(), &KEY).unwrap();
    assert_eq!(new.servers.len(), 2);
    assert!(store.change(&request, delete(), &KEY).is_err());
    assert!(store.target(&request, "web", &KEY).is_err());
    let id = &new.snapshots[0].id;
    let snapshot = fs::read_to_string(store.dir.join(format!("{id}.json"))).unwrap();
    assert!(!snapshot.contains("fixture"));
    request.revision = new.revision;
    request.confirmed = false;
    assert!(store.rollback(&request, id, &KEY).is_err());
    request.confirmed = true;
    let wrong = Reviewed {
        source: Source::Claude,
        revision: "absent".into(),
        confirmed: true,
    };
    assert!(store.rollback(&wrong, id, &KEY).is_err());
    assert!(store.rollback(&request, id, &[11; 32]).is_err());
    let path = store.home.join(request.source.location());
    let edited = fs::read_to_string(&path)
        .unwrap()
        .replace("fixture-user", "another-account");
    fs::write(&path, &edited).unwrap();
    assert!(store.rollback(&request, id, &KEY).is_err());
    request.revision = store.scan(request.source).revision;
    let restored = store.rollback(&request, id, &KEY).unwrap();
    assert_eq!(restored.servers.len(), 3);
    assert_eq!(restored.snapshots.len(), 2);
    let text = fs::read_to_string(path).unwrap();
    assert!(text.contains("another-account") && text.contains("fixture-secret"));
}
#[test]
fn codex_toml_keeps_existing_settings_and_never_echoes_auth() {
    let toml = br#"# preserve
model = "other"
[mcp_servers.editor]
command = "fixture-exe"
args = ["fixture-args"]
[mcp_servers.editor.env]
API_TOKEN = "fixture-secret"
[mcp_servers.web]
url = "https://example.test/mcp"
bearer_token_env_var = "fixture-bearer"
"#;
    let (_dir, store, mut request) = fixture(Source::Codex, toml);
    let updated = store
        .change(
            &request,
            Change::Add {
                name: "relay".into(),
                endpoint: "https://relay.test/mcp".into(),
            },
            &KEY,
        )
        .unwrap();
    assert!(!serde_json::to_string(&updated).unwrap().contains("fixture"));
    assert_eq!(updated.servers.len(), 3);
    let current = fs::read_to_string(store.home.join(request.source.location())).unwrap();
    assert!(current.contains("fixture-secret") && current.contains("# preserve"));
    request.revision = updated.revision;
    let new = store
        .rollback(&request, &updated.snapshots[0].id, &KEY)
        .unwrap();
    assert_eq!(new.servers.len(), 2);
}
#[test]
fn untrusted_paths_scripts_and_malformed_entries_never_become_actions() {
    for bad in [
        "https://127.0.0.1/mcp",
        "https://example.test/private-value",
        "https://example.test/mcp?token=not-safe",
        "https://name:pass@example.test/mcp",
        "http://example.test/mcp",
        "file:///script",
        "https://example.test:8888/mcp",
        "https://example.test/a/../mcp",
    ] {
        assert!(config::endpoint(bad).is_err(), "{bad}");
    }
    assert!(serde_json::from_str::<Reviewed>(
        r#"{"source":"../../other","confirmed":true,"revision":"absent"}"#
    )
    .is_err());
    assert!(serde_json::from_str::<Change>(r#"{"action":"add","name":"x","endpoint":"https://example.test/mcp","command":"unexpected"}"#).is_err());
    let (_dir, store, request) = fixture(Source::Claude, b"{bad");
    assert_eq!(store.scan(request.source).status, "blocked");
    assert!(store
        .change(
            &request,
            Change::Remove {
                name: "other".into()
            },
            &KEY
        )
        .is_err());
    assert!(!store.dir.exists());
}
#[tokio::test]
async fn selected_loopback_head_never_forwards_headers_follows_redirects_or_installs_scripts() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let url = format!("http://127.0.0.1:{port}/mcp");
    let input = serde_json::json!({"mcpServers":{"local":{"url":url,"headers":{"Authorization":"fixture-head"}},"unknown":{"command":"unknown-file"}}});
    let (_dir, store, request) = fixture(Source::Claude, &serde_json::to_vec(&input).unwrap());
    let (target, id) = store.target(&request, "local", &KEY).unwrap();
    assert_eq!(target.as_str(), url);
    assert!(store.scan(request.source).servers[0].protected);
    assert!(store
        .change(
            &request,
            Change::Add {
                name: "other".into(),
                endpoint: url
            },
            &KEY
        )
        .is_err());
    let receiver = std::thread::spawn(move || {
        let (mut s, _) = listener.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut request = Vec::new();
        for byte in std::io::BufReader::new((&s).take(4096)).bytes() {
            request.push(byte.unwrap());
            if request.ends_with(b"\r\n\r\n") {
                break;
            }
        }
        let received = String::from_utf8(request).unwrap().to_lowercase();
        assert!(received.starts_with("head /mcp http/1.1"));
        assert!(!received.contains("authorization") && !received.contains("fixture-head"));
        write!(s,"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/sse\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        listener
    });
    assert_eq!(probe(id, TIMEOUT, head(target)).await.status, Some(302));
    let listener = receiver.join().unwrap();
    listener.set_nonblocking(true).unwrap();
    assert!(listener.accept().is_err());
    for raw in [
        "http://localhost:8080/mcp",
        "http://127.0.0.1:8090/admin",
        "http://127.0.0.1:8899@other.test/mcp",
        "http://127.0.0.1:1080/mcp?token=fixture",
        "http://127.0.0.1:25/mcp",
    ] {
        assert!(config::probe_target(raw).is_err());
    }
}
#[tokio::test]
async fn single_probe_times_out_and_reports_only_the_status() {
    let late = probe(
        "id".into(),
        Duration::from_millis(2),
        std::future::pending(),
    )
    .await;
    assert!(late.timed_out && late.status.is_none());
    let auth = probe("id".into(), TIMEOUT, async { Ok(401) }).await;
    assert_eq!(auth.status, Some(401));
    assert!(!auth.timed_out);
}
