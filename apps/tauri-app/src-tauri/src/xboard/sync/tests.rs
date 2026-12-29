use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const CODE: &str = "AbCdEf123456-_abcdefghijklmnopqr";

fn signed_feed(signature: &str) -> String {
    format!("{OFFICIAL_FEED}/hub-api/subscription/{signature}/universal")
}

#[cfg(desktop)]
#[tokio::test]
async fn isolated_keyring_mock_upgrades_legacy_password_and_preserves_it_on_failure() {
    use super::super::{forget_from, read_from, save_to, LOCKED};
    use ::keyring::{mock::MockCredential, Entry, Error};
    // Per-test mock entry only. Never replace the global credential backend.
    let vault = Entry::new_with_credential(Box::<MockCredential>::default());
    assert!(read_from(&vault).unwrap().is_none());
    let legacy = json!({"origin": OFFICIAL, "authorization":"legacy"}).to_string();
    let wide: Vec<u8> = legacy.encode_utf16().flat_map(u16::to_le_bytes).collect();
    for bytes in [legacy.as_bytes(), wide.as_slice()] {
        vault.set_secret(bytes).unwrap();
        let Some(Stored::Manual(profile)) = read_from(&vault).unwrap() else {
            panic!()
        };
        assert_eq!(profile.authorization, "legacy");
    }
    let mut oversize = good();
    oversize["authorization"] = json!("a".repeat(1800));
    oversize["subscribe_url"] = json!(format!("{OFFICIAL}/feed?token={}", "b".repeat(1200)));
    assert_eq!(
        save_to(&vault, &parse(OFFICIAL, &oversize).unwrap()),
        Err(LOCKED)
    );
    let mock = vault
        .get_credential()
        .downcast_ref::<MockCredential>()
        .unwrap();
    mock.set_error(Error::NoStorageAccess(Box::new(std::io::Error::other(
        "private backend detail",
    ))));
    let data = json!({"origin":OFFICIAL_FEED,"planName":"星光","subscribeUrl":signed_feed(&"ef00".repeat(16))});
    let attempt = |code: String| async {
        SyncState::default()
            .consume(
                Some(code),
                |_, _| async { Ok(data.clone()) },
                |value| save_to(&vault, value),
            )
            .await
    };
    assert!(matches!(attempt(CODE.to_owned()).await, Err(Keyring)));
    assert!(matches!(read_from(&vault), Ok(Some(Stored::Manual(_)))));
    let plan = attempt("B".repeat(32)).await.unwrap();
    assert!(!serde_json::to_string(&plan).unwrap().contains("ef00"));
    let Some(Stored::Linked {
        plan,
        subscribe_url: Some(raw),
        ..
    }) = read_from(&vault).unwrap()
    else {
        panic!()
    };
    assert!(official_feed(&raw));
    assert_eq!(plan.name.as_deref(), Some("星光"));
    forget_from(&vault).unwrap();
    forget_from(&vault).unwrap();
    assert!(read_from(&vault).unwrap().is_none());
    vault.set_secret(&wide[..wide.len() - 1]).unwrap();
    assert!(matches!(read_from(&vault), Err(LOCKED)));
}

#[test]
fn official_hub_signed_urls_have_one_unambiguous_format() {
    let signed = signed_feed(&"ab12".repeat(16));
    assert!(official_feed(&signed));
    for bad in [
        signed_feed(&"a".repeat(63)),
        signed_feed(&"0".repeat(65)),
        signed_feed(&"F".repeat(64)),
        signed_feed(&"g".repeat(64)),
        signed_feed(&"%31".repeat(64)),
        format!("{signed}?token=other"),
        format!("{signed}/"),
        signed.replace("/hub-api/", "/x/../hub-api/"),
        signed.replace("universal", "other"),
    ] {
        let data = json!({"origin":OFFICIAL_FEED,"subscribeUrl":bad});
        assert!(matches!(parse(OFFICIAL, &data), Err(InvalidResponse)));
    }
}

fn good() -> Value {
    json!({
        "origin": OFFICIAL, "authorization":"Bearer private-auth",
        "subscribe_url":"https://sub.astelume.cc.cd/api/v1/client/subscribe?token=private-feed",
        "plan":{"name":"星光 · Pro"}, "transfer_enable":0, "u":5,"d":3,
        "expired_at":1900000000, "next_reset_at":1800000000,
        "token":"private-token", "email":"private-address"
    })
}

#[test]
fn links_accept_only_one_exact_code_without_decoding_or_forwarding_parameters() {
    let launch = |raw: &str| launch_code([OsString::from(raw)].into_iter());
    let valid = format!("{LINK}{CODE}");
    assert_eq!(launch(&valid).as_deref(), Some(CODE));
    assert!(launch_code([valid.as_str().into(), "extra".into()].into_iter()).is_none());
    assert!(launch_code(std::iter::empty()).is_none());
    for bad in [
        "",
        "short",
        "sk-example",
        "Sk-example",
        " leading",
        "trailing ",
        "hello\nthere",
        "test!\r\n",
        "test\0injection",
        "无效字符字符",
        "%41ABCDEF",
        "foo.bar",
        "a?token=b",
        "abc123#fragment",
        "abc123&code=again",
        "abc123&origin=https://wrong.test",
        "https://site.test/feed?token=abc",
        &"x".repeat(31),
        &"x".repeat(33),
        &format!("sk-{}", "X".repeat(29)),
        &format!("{}\r", "x".repeat(31)),
        &"x".repeat(129),
    ] {
        assert!(!valid_code(bad));
        assert!(launch(&format!("{LINK}{bad}")).is_none());
    }
    for wrong in [
        "https://net/sync?code=abc123",
        "astelume://net:443/sync?code=abc123",
        "astelume://net/sync/?code=abc123",
        "astelume://user@net/sync?code=abc123",
        "astelume://net/other/../sync?code=abc123",
        "astelume://net/sync?token=abc123",
    ] {
        assert!(launch(wrong).is_none());
    }
    assert!(valid_code(&"_".repeat(32)));
}

#[test]
fn source_is_not_supplied_by_links_ipc_or_the_exchange_reply() {
    let custom = "https://gateway.test";
    assert_eq!(
        endpoint(OFFICIAL, None).unwrap().as_str(),
        format!("{OFFICIAL}{PATH}")
    );
    assert_eq!(
        endpoint(custom, Some(custom)).unwrap().as_str(),
        format!("{custom}{PATH}")
    );
    for bad in [
        "http://host.test",
        "https://user@host.test",
        "https://host.test:8080",
        "https://host.test/",
        "https://host.test/v1",
        "https://host.test?token=oops",
        "https://host.test#",
        "https://127.1",
        "https://169.254.169.254",
        "https://2130706433",
        "https://10.0.0.1",
        "https://[::1]",
        "https://[::ffff:127.0.0.1]",
        "https://host.local",
        "https://host.internal",
        "https://host.test\n",
    ] {
        assert_eq!(endpoint(bad, Some(bad)), Err(InvalidSource));
    }
    for other in [
        custom,
        "https://astelume.cc.cd.bad.test",
        "https://sub.astelume.cc.cd.bad.test",
    ] {
        assert_eq!(endpoint(other, None), Err(InvalidSource));
        let mut data = good();
        data["origin"] = json!(other);
        assert!(matches!(parse(OFFICIAL, &data), Err(InvalidSource)));
    }
    assert_eq!(endpoint(OFFICIAL_FEED, None), Err(InvalidSource));
    assert_eq!(
        endpoint(OFFICIAL_FEED, Some(OFFICIAL_FEED)),
        Err(InvalidSource)
    );
    let site = "https://custom.astelume.cc.cd";
    let mut cross = good();
    cross["origin"] = json!(site);
    assert!(matches!(parse(site, &cross), Err(InvalidSource)));
    let mut custom_data = good();
    custom_data["origin"] = json!(custom);
    assert!(matches!(parse(custom, &custom_data), Err(InvalidSource)));
    custom_data["subscribe_url"] = json!("https://gateway.test/feed");
    assert!(parse(custom, &custom_data).is_ok());
}

#[tokio::test]
async fn hub_phase_two_direct_response_stores_signed_feed_and_only_returns_plan_summary() {
    let data = json!({
        "origin": OFFICIAL_FEED,
        "subscribeUrl": signed_feed(&"ab12".repeat(16)),
        "planName": "星光 · Pro",
        "expiresAt": 1900000000, "quotaBytes": 4294967296u64, "usedBytes": 0
    });
    let code = CODE;
    assert_eq!(code.len(), 32);
    let result = SyncState::default()
        .consume(
            Some(code.into()),
            |url, value| async move {
                assert_eq!(url.as_str(), format!("{OFFICIAL}{PATH}"));
                assert_eq!(value, code);
                mock(200, "application/json", &data.to_string()).await
            },
            |record| {
                let Stored::Linked {
                    subscribe_url: Some(url),
                    authorization: None,
                    ..
                } = record
                else {
                    panic!()
                };
                assert_eq!(url, &signed_feed(&"ab12".repeat(16)));
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        json!({
            "origin":OFFICIAL_FEED, "name":"星光 · Pro", "expiresAt":1900000000,
            "quota":4294967296u64, "used":0,"resetAt":null, "snapshot":true
        })
    );
}

#[test]
fn hub_camel_case_fields_cannot_smuggle_another_host_or_invalid_summary() {
    let mut data = json!({"origin":OFFICIAL_FEED,"subscribeUrl":signed_feed(&"ab12".repeat(16)),"planName":"ab12".repeat(16),"expiresAt":null});
    assert!(matches!(
        parse(OFFICIAL, &data),
        Ok(Stored::Linked {
            plan: Plan { name: None, .. },
            ..
        })
    ));
    assert!(matches!(
        parse("https://custom.test", &data),
        Err(InvalidSource)
    ));
    for key in ["quotaBytes", "usedBytes", "expiresAt", "resetAt"] {
        for n in [
            json!(-1),
            json!(0.25),
            json!("0"),
            json!(9007199254740992u64),
        ] {
            let mut bad = data.clone();
            bad[key] = n;
            assert!(matches!(parse(OFFICIAL, &bad), Err(InvalidResponse)));
        }
    }
    data["subscribe_url"] = json!("https://sub.astelume.cc.cd/other");
    assert!(matches!(parse(OFFICIAL, &data), Err(InvalidResponse)));
    data.as_object_mut().unwrap().remove("subscribe_url");
    for feed in [
        "https://evil.test/sub",
        "http://sub.astelume.cc.cd/feed",
        "https://astelume.cc.cd/feed",
    ] {
        data["subscribeUrl"] = json!(feed);
        assert!(matches!(parse(OFFICIAL, &data), Err(InvalidSource)));
    }
}

#[test]
fn alias_paths_hide_encoded_secrets_but_preserve_display_labels() {
    let mut data = json!({"origin":OFFICIAL_FEED,"subscribe_url":"https://sub.astelume.cc.cd/s/%2573ecret","planName":"Plus"});
    for (name, expected) in [("Plus", Some("Plus")), ("secret", None)] {
        data["planName"] = json!(name);
        let Stored::Linked { plan, .. } = parse(OFFICIAL, &data).unwrap() else {
            panic!()
        };
        assert!(plan.snapshot);
        assert_eq!(plan.name.as_deref(), expected);
    }
}

#[test]
fn only_valid_credentials_reach_storage_and_only_summary_fields_reach_ipc() {
    let expected = json!({"origin": OFFICIAL,"name":"星光 · Pro","quota":0,"used":8,
        "expiresAt":1900000000,"resetAt":1800000000});
    for data in [
        good(),
        json!({"ok":true,"data":good()}),
        json!({"success":true,"data":good()}),
    ] {
        let record = parse(OFFICIAL, &data).unwrap();
        let bytes = serde_json::to_vec(&record).unwrap();
        let Stored::Linked {
            plan,
            authorization,
            subscribe_url,
        } = serde_json::from_slice(&bytes).unwrap()
        else {
            panic!()
        };
        assert_eq!(authorization.as_deref(), Some("Bearer private-auth"));
        assert!(subscribe_url.unwrap().ends_with("private-feed"));
        assert_eq!(serde_json::to_value(plan).unwrap(), expected);
    }
    for data in [
        json!({"origin":OFFICIAL, "authorization":"independent"}),
        json!({"origin":OFFICIAL, "subscribe_url":"https://astelume.cc.cd/feed"}),
    ] {
        assert!(parse(OFFICIAL, &data).is_ok());
    }
    for name in [
        "private-token",
        "套餐 private-feed",
        "private-feed",
        "private-auth",
        "https://feed.test",
        "bad\nname",
        "sk-example",
        &"A".repeat(81),
    ] {
        let mut data = good();
        data["plan"]["name"] = json!(name);
        assert!(matches!(
            parse(OFFICIAL, &data).unwrap(),
            Stored::Linked {
                plan: Plan { name: None, .. },
                ..
            }
        ));
    }
    let legacy = json!({"origin":OFFICIAL, "authorization":"manual"});
    let saved: Stored = serde_json::from_value(legacy.clone()).unwrap();
    assert!(matches!(saved, Stored::Manual(_)));
    assert_eq!(serde_json::to_value(saved).unwrap(), legacy);
    assert!(serde_json::from_value::<Profile>(good()).is_err());
}

#[test]
fn reject_malformed_credentials_even_when_a_second_field_is_usable() {
    for data in [
        Value::Null,
        json!([]),
        json!({"origin":OFFICIAL}),
        json!({"ok":false,"data":good()}),
        json!({"success":false,"data":good()}),
        json!({"ok":true,"data":{"success":false,"origin":OFFICIAL,"authorization":"x"}}),
        json!({"data":null}),
        json!({"origin":OFFICIAL, "authorization":true}),
    ] {
        assert!(parse(OFFICIAL, &data).is_err());
    }
    for bad in [
        "",
        " ",
        " token",
        "Bearer",
        "Basic abc",
        "Bearer bearer token",
        "opaque;attr=extra",
        "Bearer sk-key",
        "Bearer   sk-key",
        "test\x7f",
        "a\u{0001}b",
        "a\tb",
        "token\nother",
        "https://site.test",
        &"a".repeat(1851),
    ] {
        let mut data = good();
        data["authorization"] = json!(bad);
        assert!(parse(OFFICIAL, &data).is_err());
    }
    for bad in [
        "http://astelume.cc.cd/feed",
        "https://astelume.cc.cd",
        "https://astelume.cc.cd/?",
        "https:astelume.cc.cd/not-a-url",
        "https://@astelume.cc.cd/empty-user",
        "https://sub.astelume.cc.cd.evil.test/a",
        "https://127.0.0.1/secret",
        "https://@other.test/a",
        "https://u:p@astelume.cc.cd/feed",
        "https://astelume.cc.cd/feed#private",
        "https://astelume.cc.cd/feed?token=a%0d%0A",
        "https://astelume.cc.cd/feed?token=a%250d%250A",
        "https://astelume.cc.cd/feed?token=a%2525252500",
        "https://astelume.cc.cd/feed\u{7f}",
        &format!("{OFFICIAL}/{}", "a".repeat(2049)),
    ] {
        let mut data = good();
        data["subscribe_url"] = json!(bad);
        assert!(parse(OFFICIAL, &data).is_err());
    }
}

#[tokio::test]
async fn echoed_code_and_percent_encoded_token_are_not_displayed() {
    for (name, code) in [
        ("套餐 AbCdEf123456-_abcdefghijklmnopqr", CODE),
        ("隐藏 secret1", CODE),
    ] {
        let mut data = good();
        data["plan"]["name"] = json!(name);
        data["subscribe_url"] = json!("https://astelume.cc.cd/feed?token=%73ecret1");
        let plan = SyncState::default()
            .consume(
                Some(code.to_owned()),
                |_, _| async { Ok(data) },
                |saved| {
                    assert!(matches!(
                        saved,
                        Stored::Linked {
                            plan: Plan { name: None, .. },
                            ..
                        }
                    ));
                    Ok(())
                },
            )
            .await
            .unwrap();
        assert!(plan.name.is_none());
    }
}

#[tokio::test]
async fn launch_is_confirmed_once_and_expiry_never_sends_a_request() {
    let state = SyncState::default();
    let offer = || state.accept([format!("{LINK}{CODE}").into()].into_iter());
    assert!(offer());
    assert!(!offer());
    assert_eq!(
        serde_json::to_value(state.status().unwrap()).unwrap(),
        json!({"origin":OFFICIAL,"pending":true})
    );
    let result = state
        .consume(
            None,
            |url, code| async move {
                assert_eq!(url.as_str(), format!("{OFFICIAL}{PATH}"));
                assert_eq!(code, CODE);
                Ok(good())
            },
            |saved| {
                assert!(matches!(saved, Stored::Linked { .. }));
                Ok(())
            },
        )
        .await
        .unwrap();
    assert!(!serde_json::to_string(&result).unwrap().contains("private"));
    assert!(!state.status().unwrap().pending);
    for (code, err) in [
        (None, Expired),
        (Some(CODE.into()), AlreadySaved),
        (Some("x".into()), InvalidCode),
    ] {
        assert!(
            matches!(state.consume(code, |_,_| async {panic!()}, |_| panic!()).await, Err(e) if e==err)
        );
    }
    *state.pending.lock().unwrap() = Some((Instant::now() - TTL, CODE.into()));
    assert!(matches!(
        state
            .consume(None, |_, _| async { panic!() }, |_| panic!())
            .await,
        Err(Expired)
    ));
}

#[tokio::test]
async fn an_ambiguous_outcome_is_not_success_and_a_busy_operation_never_replays() {
    let state = SyncState::default();
    let hits = AtomicUsize::new(0);
    let save_count = AtomicUsize::new(0);
    let save = |_: &Stored| {
        save_count.fetch_add(1, Ordering::Relaxed);
        Err("private-keyring-error")
    };
    let guarded = state.lock().unwrap();
    assert!(matches!(
        state
            .consume(Some(CODE.into()), |_, _| async { panic!() }, save)
            .await,
        Err(Busy)
    ));
    drop(guarded);
    for (i, (response, expected)) in [
        (Err(UnknownOutcome), UnknownOutcome),
        (Err(TimedOut), TimedOut),
        (Err(Invalidated), Invalidated),
        (Ok(json!({})), InvalidSource),
        (Ok(good()), Keyring),
    ]
    .into_iter()
    .enumerate()
    {
        for _ in 0..2 {
            let result = state
                .consume(
                    Some(format!("{}{i}", &CODE[..31])),
                    |_, _| async {
                        hits.fetch_add(1, Ordering::Relaxed);
                        response.clone()
                    },
                    save,
                )
                .await;
            assert_eq!(result.err(), Some(expected));
        }
    }
    assert_eq!(hits.load(Ordering::Relaxed), 5);
    assert_eq!(save_count.load(Ordering::Relaxed), 1);
}

// Supply only an in-process peer to the HTTP layer. Production calls this layer
// after HTTPS validation, public-address checking and DNS pinning.
async fn mock(status: u16, content_type: &str, body: &str) -> Result<Value, SyncError> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}{PATH}", listener.local_addr().unwrap())).unwrap();
    let response = format!("HTTP/1.1 {status} Mock\r\nConnection: close\r\nContent-Type: {content_type}\r\nLocation: /redirect\r\nContent-Length: {}\r\n\r\n{body}", body.len());
    let peer = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"}") {
            let mut bytes = [0; 1024];
            let n = socket.read(&mut bytes).await.unwrap();
            assert!(n > 0 && request.len() < 4096);
            request.extend_from_slice(&bytes[..n]);
        }
        let request = String::from_utf8(request).unwrap();
        let (headers, payload) = request.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with(&format!("POST {PATH} HTTP/1.1\r\n")));
        assert!(!headers.contains(CODE));
        let lower = headers.to_ascii_lowercase();
        assert!(lower.contains("content-type: application/json"));
        for header in [
            "authorization:",
            "cookie:",
            "origin:",
            "referer:",
            "sec-fetch-site:",
        ] {
            assert!(!lower.contains(header));
        }
        assert_eq!(
            serde_json::from_str::<Value>(payload).unwrap(),
            json!({"code":CODE})
        );
        let _ = socket.write_all(response.as_bytes()).await;
    });
    let client = routing::builder(routing::NetworkPurpose::Subscription, 2)
        .unwrap()
        .retry(reqwest::retry::never())
        .build()
        .unwrap();
    let result = post(client, url, CODE.into()).await;
    peer.await.unwrap();
    result
}

#[tokio::test]
async fn a_stalled_response_is_an_unconfirmed_timeout_without_network_retry() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}{PATH}", listener.local_addr().unwrap())).unwrap();
    let client = routing::builder(routing::NetworkPurpose::Subscription, 2)
        .unwrap()
        .timeout(Duration::from_millis(250))
        .retry(reqwest::retry::never())
        .build()
        .unwrap();
    // A loopback listener with an open queue accepts TCP but never provides a response.
    assert_eq!(post(client, url, CODE.into()).await, Err(TimedOut));
    let _only_request = tokio::time::timeout(Duration::from_secs(1), listener.accept())
        .await
        .unwrap()
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(30), listener.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn post_contract_statuses_and_redirection_are_single_shot_and_redacted() {
    let json = "application/json; charset=utf-8";
    assert_eq!(mock(200, json, &good().to_string()).await.unwrap(), good());
    for (status, expected) in [
        (302, UnknownOutcome),
        (400, InvalidCode),
        (404, Unavailable),
        (401, Forbidden),
        (403, Forbidden),
        (409, Invalidated),
        (410, Expired),
        (429, RateLimited),
        (500, UnknownOutcome),
        (503, Unavailable),
    ] {
        let err = mock(status, json, "private server message")
            .await
            .unwrap_err();
        assert_eq!(err, expected);
        assert!(!serde_json::to_string(&err).unwrap().contains("private"));
    }
    assert_eq!(mock(200, "text/html", "{}").await, Err(InvalidResponse));
    assert_eq!(mock(200, json, "invalid").await, Err(InvalidResponse));
    assert_eq!(
        mock(200, json, &"a".repeat(MAX_BODY + 1)).await,
        Err(InvalidResponse)
    );
}
