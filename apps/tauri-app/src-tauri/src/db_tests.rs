use super::*;
fn legacy(id: &str, p: &str, t: bool) -> Value {
    json!({"id":id,"title":"first","gateway":"https://a.example","updatedAt":"2026","model":"m","protocol":p,
        "temperature":0.5,"systemPrompt":"keep","thinking":t,"source":"live","messages":[]})
}
fn scope() -> Scope {
    Scope {
        source: "live".into(),
        gateway: Some("https://a.example".into()),
    }
}
fn change(id: &str, revision: i64, items: Value) -> Change {
    let (raw, _) = upgrade_v1(id, &legacy(id, "openai-chat", false).to_string()).unwrap();
    let mut meta: Value = serde_json::from_str(&raw).unwrap();
    meta["revision"] = json!(revision);
    serde_json::from_value(
        json!({"id":id,"revision":revision,"metadata":meta,"removed":[],"upserts":items}),
    )
    .unwrap()
}
fn message(id: &str) -> Value {
    json!({"id":id,"role":"assistant","content":"sk-example-credential","reasoningContent":"hello","createdAt":"2026","usage":{"inputTokens":2}})
}

#[test]
fn branch_edges_survive_v3_v4_migration_and_reopen() {
    for version in [3, 4] {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path()).unwrap();
        let mut child = message("answer");
        child["branchId"] = json!("fork");
        child["priorStages"] = json!([{"model":"research","usage":{"inputTokens":42,"outputTokens":11,"totalTokens":53},"usageEstimated":false,"cost":{"total":0.5,"currency":"USD","minimum":false}}]);
        child["parentId"] = json!("prompt");
        child["siblingBranchIds"] = json!(["main", "sibling"]);
        let mut batch = change("fork", 0, json!([message("prompt"), child]));
        let meta = batch.metadata.as_mut().unwrap();
        meta.schema_version = version;
        meta.summary.branch_root_id = Some("main".to_owned());
        db.apply(batch).unwrap();
        db.0.lock()
            .unwrap()
            .pragma_update(None, "user_version", version)
            .unwrap();
        drop(db);
        let db = Database::open(dir.path()).unwrap();
        let row = serde_json::to_value(db.load(Some("fork")).unwrap().remove(0)).unwrap();
        assert_eq!(row["branchRootId"], "main");
        assert_eq!(row["messages"][1]["parentId"], "prompt");
        assert_eq!(row["messages"][1]["branchId"], "fork");
        assert_eq!(row["messages"][1]["priorStages"], child["priorStages"]);
        assert_eq!(
            row["messages"][1]["siblingBranchIds"],
            json!(["main", "sibling"])
        );
        child["parentId"] = json!("answer");
        assert!(db.apply(change("fork", 1, json!([child]))).is_err());
        assert_eq!(
            db.load(Some("fork")).unwrap()[0].metadata.summary.revision,
            1
        );
    }
}

#[test]
fn tool_timeline_and_legacy_steps_survive_sqlite_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path()).unwrap();
    let mut answer = message("reply");
    let steps = json!([
        {"kind":"diff","title":"change","content":"old format"},
        {"kind":"tool","key":"tool-1","title":"lookup","content":"notes",
         "startedMs":11.25,"elapsedMs":30.5,"state":"complete"}
    ]);
    answer["steps"] = steps.clone();
    db.apply(change("timeline", 0, json!([answer]))).unwrap();
    drop(db);
    let db = Database::open(dir.path()).unwrap();
    let row = serde_json::to_value(db.load(Some("timeline")).unwrap().remove(0)).unwrap();
    assert_eq!(row["messages"][0]["steps"], steps);
    answer["steps"][1]["elapsedMs"] = json!(-1);
    assert!(db.apply(change("invalid", 0, json!([answer]))).is_err());
    answer["steps"][1]["state"] = json!("unverified");
    assert!(serde_json::from_value::<Message>(answer).is_err());
}

#[test]
fn arena_telemetry_survives_sqlite_reopen_and_version_selection() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path()).unwrap();
    let usage = json!({
        "inputTokens": 100, "outputTokens": 10, "totalTokens": 110,
        "cacheReadTokens": 30, "cacheWriteTokens": 20, "cacheWrite1hTokens": 7,
        "cacheWrite12hTokens": 3
    });
    let mut winner = message("winner");
    winner["usage"] = usage.clone();
    winner["comparisonId"] = json!("question");
    winner["adopted"] = json!(true);
    winner["versions"] =
        json!([{"content":"partial","createdAt":"2026","usageEstimated":true,"usage":usage}]);
    winner["version"] = json!(1);
    db.apply(change("arena", 0, json!([winner]))).unwrap();
    drop(db);
    let db = Database::open(dir.path()).unwrap();
    let row = serde_json::to_value(db.load(Some("arena")).unwrap().remove(0)).unwrap();
    let answer = &row["messages"][0];
    assert_eq!(answer["usage"], usage);
    assert_eq!(answer["adopted"], true);
    assert_eq!(answer["versions"][0]["usage"], usage);
    assert_eq!(answer["versions"][0]["usageEstimated"], true);
}

#[test]
fn v4_extensions_round_trip_in_v3_without_rewriting_old_rows() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path()).unwrap();
    db.apply(change("old", 0, json!([message("a")]))).unwrap();
    let lane = json!({"model":"m","protocol":"openai-chat","group":"plus","reasoning":{"mode":"default"},"temperature":0.4});
    let mut agent = lane.clone();
    agent["name"] = json!("review");
    agent["systemPrompt"] = json!("verify");
    let mut update = change(
        "new",
        0,
        json!([{
          "id":"ask","role":"user","content":"question","createdAt":"2026",
          "attachments":[{"kind":"text","name":"file.ts","text":"local"}]
        },{
          "id":"answer","role":"assistant","content":"new","createdAt":"2026","elapsedMs":12.25,"ttftMs":3,"route":lane,
          "version":1,"versions":[{"content":"first sk-example-sensitive","createdAt":"2026","route":lane}],
          "stage":{"run":"r","index":1,"agent":agent},"channel":3,"adopted":true
        }]),
    );
    let mut meta = serde_json::to_value(update.metadata.take().unwrap()).unwrap();
    meta["projectId"] = json!("p");
    meta["pinned"] = json!(true);
    meta["parentId"] = json!("old");
    meta["group"] = json!("base");
    meta["pipeline"] = json!({"id":"test","name":"draft","nodes":[agent]});
    meta["extraLanes"] = json!([lane]);
    update.metadata = Some(serde_json::from_value(meta).unwrap());
    db.apply(update).unwrap();
    drop(db);
    let db = Database::open(dir.path()).unwrap();
    let item = serde_json::to_value(db.load(Some("new")).unwrap().remove(0)).unwrap();
    assert_eq!(item["parentId"], "old");
    assert_eq!(item["group"], "base");
    assert_eq!(item["extraLanes"][0]["group"], "plus");
    assert_eq!(item["pipeline"]["nodes"][0]["systemPrompt"], "verify");
    assert_eq!(item["messages"][0]["attachments"][0]["text"], "local");
    assert_eq!(
        item["messages"][1]["versions"][0]["content"],
        "first [已隐藏密钥]"
    );
    assert_eq!(item["messages"][1]["stage"]["agent"]["name"], "review");
    assert_eq!(item["messages"][1]["elapsedMs"], 12.25);
    let page = serde_json::to_value(db.summaries(scope(), None, 10).unwrap()).unwrap();
    assert!(page["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["pinned"] == true && i["projectId"] == "p"));
    assert_eq!(db.load(Some("old")).unwrap()[0].messages[0].id, "a");
}

#[test]
fn migrates_v1_in_place_all_protocols_and_isolates_invalid_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("astelume.sqlite3");
    let db = Connection::open(&path).unwrap();
    db.execute_batch(V1).unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    for (id, p, t) in [
        ("a", "openai-chat", true),
        ("b", "openai-responses", true),
        ("c", "anthropic-messages", true),
        ("d", "openai-chat", false),
    ] {
        db.execute(
            "INSERT INTO conversations VALUES(?1,'2026',?2)",
            params![id, legacy(id, p, t).to_string()],
        )
        .unwrap();
    }
    db.execute_batch("INSERT INTO conversations VALUES('broken','2026','{'); INSERT INTO messages VALUES('c','bad',0,'{');").unwrap();
    let msg = message("one").to_string();
    db.execute("INSERT INTO messages VALUES('c','one',1,?1)", [&msg])
        .unwrap();
    drop(db);
    for _ in 0..2 {
        let db = Database::open(dir.path()).unwrap();
        assert_eq!(db.count(), Ok(4));
        let rows = db.load(None).unwrap();
        assert_eq!(rows.len(), 4);
        assert!(matches!(rows[0].metadata.reasoning, Intent::Default));
        assert!(matches!(
            rows[1].metadata.reasoning,
            Intent::Budget { tokens: 2048 }
        ));
        assert_eq!(rows[1].messages.len(), 1);
        assert_eq!(
            rows[1].messages[0].reply.reasoning_content.as_deref(),
            Some("hello")
        );
        assert_eq!(rows[1].metadata.system_prompt, "keep");
        for c in &rows[2..] {
            assert!(matches!(&c.metadata.reasoning,Intent::Effort{effort} if effort=="high"));
        }
        let page = db.summaries(scope(), None, 2).unwrap();
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.items[0].cursor.id, "d");
        assert!(serde_json::to_string(&page)
            .unwrap()
            .find("messages")
            .is_none());
        let end = db.summaries(scope(), page.next_cursor, 2).unwrap();
        assert_eq!(end.items[0].cursor.id, "b");
        assert!(end.next_cursor.is_none());
        let mut other = scope();
        other.gateway = Some("https://b.example".into());
        assert!(db.summaries(other, None, 30).unwrap().items.is_empty());
        let raw = db.0.lock().unwrap();
        assert_eq!(
            raw.query_row(
                "SELECT payload FROM messages WHERE message_id='one'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            msg
        );
        assert_eq!(
            raw.query_row(
                "SELECT count(*) FROM conversations WHERE source IS NULL",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            raw.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
    }
    let conn = Connection::open(path).unwrap();
    conn.pragma_update(None, "user_version", 9).unwrap();
    assert!(Database::open(dir.path()).is_err());
    assert_eq!(
        conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        9
    );
}

#[test]
fn incrementally_updates_across_connections_and_rolls_back_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let a = Database::open(dir.path()).unwrap();
    let b = Database::open(dir.path()).unwrap();
    assert_eq!(
        a.apply(change("c", 0, json!([message("a"), message("b")]))),
        Ok(1)
    );
    let mut update = message("a");
    update["content"] = json!("updated");
    a.0.lock().unwrap().execute_batch("CREATE TRIGGER fail_unrelated BEFORE UPDATE ON messages WHEN OLD.message_id='b' BEGIN SELECT RAISE(ABORT,'unrelated update'); END;
        CREATE TRIGGER fail_insertion BEFORE INSERT ON messages WHEN NEW.message_id='reject' BEGIN SELECT RAISE(ABORT,'failed insert'); END;").unwrap();
    assert_eq!(
        a.apply(change("c", 1, json!([update, message("c")]))),
        Ok(2)
    );
    assert_eq!(b.apply(change("c", 1, json!([]))), Err(CONFLICT));
    assert_eq!(b.delete("c", 1), Err(CONFLICT));
    assert!(a
        .apply(change("c", 2, json!([message("d"), message("reject")])))
        .is_err());
    assert!(a
        .apply(change("c", 2, json!([message("dup"), message("dup")])))
        .is_err());
    let row = b.load(Some("c")).unwrap().pop().unwrap();
    assert_eq!(row.metadata.summary.revision, 2);
    assert_eq!(row.messages.len(), 3);
    assert_eq!(row.messages[0].reply.content, "updated");
    assert_eq!(row.messages[1].reply.content, "[已隐藏密钥]");
    assert_eq!(row.messages[2].id, "c");
    b.delete("c", 2).unwrap();
    assert_eq!(
        a.0.lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn reviewed_import_replaces_order_and_rolls_back_a_failed_transcript() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path()).unwrap();
    db.apply(change(
        "c",
        0,
        json!([message("a"), message("b"), message("c")]),
    ))
    .unwrap();
    let replace = |revision, items| {
        let mut update = change("c", revision, items);
        update.replace_messages = true;
        update
    };
    db.0.lock().unwrap().execute_batch("CREATE TRIGGER fail_replacement BEFORE INSERT ON messages WHEN NEW.message_id='reject' BEGIN SELECT RAISE(ABORT,'failed insert'); END;").unwrap();
    let ids = || {
        db.load(Some("c"))
            .unwrap()
            .pop()
            .unwrap()
            .messages
            .into_iter()
            .map(|m| m.id)
            .collect::<Vec<_>>()
    };
    assert!(db
        .apply(replace(1, json!([message("b"), message("reject")])))
        .is_err());
    assert_eq!(ids(), ["a", "b", "c"]);
    assert_eq!(
        db.apply(replace(1, json!([message("c"), message("a")]))),
        Ok(2)
    );
    assert_eq!(db.apply(replace(1, json!([]))), Err(CONFLICT));
    assert_eq!(ids(), ["c", "a"]);
}
#[test]
fn rejects_broken_extensions_before_writing_a_partial_turn() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path()).unwrap();
    for (field, invalid) in [
        ("channel", json!(4)),
        ("version", json!(1)),
        ("state", json!("fake")),
        ("elapsedMs", json!(-1)),
        (
            "attachments",
            json!([{"name":"image","kind":"image","dataUrl":"https://external.invalid"}]),
        ),
        (
            "attachments",
            json!([{"name":"image","kind":"image","dataUrl":"data:image/png;base64,ZmFrZQ=="}]),
        ),
    ] {
        let mut row = message("test");
        row["role"] = json!("user");
        row[field] = invalid;
        assert!(db
            .apply(change("turn", 0, json!([message("ok"), row])))
            .is_err());
        assert!(db.load(Some("turn")).unwrap().is_empty());
    }
    let mut row = message("test");
    row["role"] = json!("user");
    row["attachments"] = json!([{"name":"image","kind":"image","dataUrl":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}]);
    assert_eq!(db.apply(change("turn", 0, json!([row]))), Ok(1));
}

#[test]
fn polish_fields_round_trip_and_unsafe_source_never_commits() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(dir.path()).unwrap();
    let mut reply = json!({
        "id":"a","role":"assistant","content":"continued","createdAt":"2026","state":"complete",
        "continuedFrom":3,"route":{"model":"gpt-5.2","group":"plus","protocol":"openai-responses","temperature":0.4,"reasoning":{"mode":"default"},"webSearch":true},
        "cost":{"currency":"USD","minimum":false,"total":0.00023},
        "citations":[{"url":"https://docs.example/test?lang=en","title":"Docs","endIndex":5}],
        "versions":[{"content":"part","createdAt":"2026","state":"error","failure":"limited"}]
    });
    let mut update = change(
        "thread",
        0,
        json!([{
        "id":"q","role":"user","content":"question","createdAt":"2026","attachments":[
            {"kind":"text","name":"a.pdf","pages":2,"text":"answer"},
            {"kind":"text","name":"b.xlsx","sheets":3,"rows":7,"text":"values"}
        ]
    },reply]),
    );
    let meta = update.metadata.as_mut().unwrap();
    meta.include_memory = Some(false);
    meta.web_search = Some(true);
    let revision = db.apply(update).unwrap();
    for bad in [
        "data:text/html,bad",
        "https://docs.example/a?%2574oken=private",
    ] {
        reply["citations"][0]["url"] = json!(bad);
        assert!(db
            .apply(change("thread", revision, json!([reply])))
            .is_err());
    }
    drop(db);
    let db = Database::open(dir.path()).unwrap();
    let item = serde_json::to_value(db.load(Some("thread")).unwrap().remove(0)).unwrap();
    assert_eq!(item["includeMemory"], false);
    assert_eq!(item["webSearch"], true);
    let attachments = &item["messages"][0]["attachments"];
    assert_eq!(attachments[0]["pages"], 2);
    assert_eq!(attachments[1]["sheets"], 3);
    assert_eq!(attachments[1]["rows"], 7);
    let answer = &item["messages"][1];
    assert_eq!(answer["route"]["webSearch"], true);
    assert_eq!(answer["cost"]["total"], 0.00023);
    assert_eq!(answer["continuedFrom"], 3);
    assert_eq!(
        answer["citations"][0]["url"],
        "https://docs.example/test?lang=en"
    );
    assert_eq!(answer["versions"][0]["failure"], "limited");
}

#[test]
fn local_index_reopens_only_in_the_original_project_and_stays_out_of_history() {
    let dir = tempfile::tempdir().unwrap();
    let store = Database::open(dir.path()).unwrap();
    let mut doc = IndexedDocument {
        id: "1".into(),
        name: "a.md".into(),
        text: "cobalt".into(),
        chunks: vec![IndexedChunk {
            start: 0,
            end: 6,
            length: 1,
            terms: vec![("cobalt".into(), 1)],
        }],
        vectors: None,
        vector_model: None,
    };
    store.kb_save("account", "a", &doc).unwrap();
    doc.text = "sk-example-invalid".into();
    assert!(store.kb_save("account", "a", &doc).is_err());
    drop(store);
    let db = Database::open(dir.path()).unwrap();
    assert!(db.kb_list("other", "a").unwrap().is_empty());
    assert!(db.kb_list("account", "b").unwrap().is_empty());
    assert_eq!(db.kb_list("account", "a").unwrap()[0].text, "cobalt");
    assert_eq!(
        db.0.lock()
            .unwrap()
            .query_row("select count(*) from conversations", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.kb_delete("account", "a", Some("1".into())).unwrap();
    assert!(db.kb_list("account", "a").unwrap().is_empty());
}
