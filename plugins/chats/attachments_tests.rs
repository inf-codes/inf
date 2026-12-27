use super::*;
use inf_codes_providers::Engine;
use inf_codes_sync::Action;
use serde_json::Value;

fn call(host: &Host, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: "chats".into(),
        action: action.into(),
        payload,
    })
}

fn open(store: &Arc<Store>) -> Host {
    let mut host = Host::default();
    crate::chats::install(&mut host, store.clone()).unwrap();
    let limits = crate::concurrency_limit::install(&mut host, store.clone()).unwrap();
    crate::providers::install(&mut host, store.clone(), Engine::empty(), limits).unwrap();
    host
}

fn setup() -> (Arc<Store>, Host, String) {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let chat = call(&host, "create", json!({"title":"Files"})).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (store, host, chat)
}

fn key(n: usize) -> String {
    format!("00000000-0000-4000-8000-{n:012x}")
}

fn part(chat: &str, n: usize, size: usize, offset: usize, data: &[u8]) -> Value {
    json!({"id":chat,"uploadId":key(n),"name":"example.txt","mimeType":"text/plain",
        "size":size,"offset":offset,"data":STANDARD.encode(data)})
}

fn counts(store: &Store) -> (i64, i64) {
    store
        .with_connection(|db| {
            db.query_row(
                "SELECT (SELECT count(*) FROM temp.chat_uploads),
                        (SELECT count(*) FROM chat_attachments)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
        })
        .unwrap()
}

#[test]
fn rejects_unsafe_metadata_and_mismatched_content_before_a_file_can_be_consumed() {
    let (store, host, chat) = setup();
    let before = host.snapshot();
    for (field, value) in [
        ("path", json!("private.txt")),
        ("uploadId", json!("arbitrary")),
        ("name", json!("../private.txt")),
        ("name", json!("..")),
        ("name", json!("file\u{202e}txt")),
        ("name", json!("C:\\fake.txt")),
        ("name", json!("a".repeat(256))),
        ("mimeType", json!("image/svg+xml")),
        ("mimeType", json!("image/png")),
        ("size", json!(0)),
        ("size", json!(MAX_ATTACHMENT_BYTES + 1)),
        ("offset", json!(1)),
        ("data", json!("not base64")),
        ("data", json!("")),
        ("data", json!("AA==")),
        ("data", json!("/w==")),
    ] {
        let mut input = part(&chat, 1, 1, 0, b"x");
        input[field] = value;
        assert_eq!(
            call(&host, "upload", input),
            Err(ActionError::InvalidPayload),
            "{field}"
        );
    }
    let big = part(&chat, 1, CHUNK + 1, 0, &vec![b'x'; CHUNK + 1]);
    assert_eq!(call(&host, "upload", big), Err(ActionError::InvalidPayload));
    assert_eq!(
        call(&host, "upload", part("missing", 1, 1, 0, b"x")),
        Err(ActionError::Unavailable)
    );
    assert_eq!(counts(&store), (0, 0));
    assert_eq!(host.snapshot(), before);
}

#[test]
fn uploads_are_ordered_idempotent_and_bound_to_one_chat_and_message() {
    let (store, host, chat) = setup();
    let other = call(&host, "create", json!({"title":"Other"})).unwrap();
    let other = other["id"].as_str().unwrap();
    let before = host.snapshot();
    let upload = |payload| call(&host, "upload", payload);
    let send = |id: &str, ids: Value| call(&host, "send", json!({"id":id,"attachments":ids}));
    let read = |id: &str, message: i64, offset: usize| {
        call(
            &host,
            "attachment",
            json!({"id":id,"messageId":message,"attachmentId":key(1),"offset":offset}),
        )
    };
    let first = part(&chat, 1, 4, 0, b"ab");
    assert_eq!(upload(first.clone()), Ok(json!({"offset":2})));
    assert_eq!(upload(first.clone()), Ok(json!({"offset":2})));
    for changed in [
        part(&chat, 1, 4, 0, b"xy"),
        part(&chat, 1, 4, 3, b"x"),
        part(&chat, 1, 3, 2, b"x"),
    ] {
        assert_eq!(upload(changed), Err(ActionError::InvalidPayload));
    }
    assert_eq!(send(&chat, json!([key(1)])), Err(ActionError::Unavailable));
    assert_eq!(
        upload(part(other, 1, 4, 2, b"cd")),
        Err(ActionError::Unavailable)
    );
    assert_eq!(upload(part(&chat, 1, 4, 2, b"cd")), Ok(json!({"offset":4})));
    assert_eq!(upload(first.clone()), Ok(json!({"offset":4})));
    assert_eq!(upload(part(&chat, 2, 0, 0, b"")), Ok(json!({"offset":0})));
    assert_eq!(read(&chat, 1, 0), Err(ActionError::Unavailable));
    assert_eq!(send(other, json!([key(1)])), Err(ActionError::Unavailable));
    assert_eq!(
        send(&chat, json!([key(1), key(1)])),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(host.snapshot(), before);
    let receipt = send(&chat, json!([key(2), key(1)])).unwrap();
    assert_eq!(receipt["text"], "");
    assert_eq!(
        receipt["attachments"],
        json!([
            {"id":key(2),"name":"example.txt","mimeType":"text/plain","size":0},
            {"id":key(1),"name":"example.txt","mimeType":"text/plain","size":4}
        ])
    );
    assert_eq!(counts(&store), (0, 2));
    assert_eq!(
        read(&chat, 1, 2),
        Ok(json!({"data":STANDARD.encode(b"cd")}))
    );
    assert_eq!(read(&chat, 1, 4), Err(ActionError::InvalidPayload));
    assert_eq!(read(&chat, 2, 0), Err(ActionError::Unavailable));
    assert_eq!(read(other, 1, 0), Err(ActionError::Unavailable));
    assert_eq!(send(&chat, json!([key(1)])), Err(ActionError::Unavailable));
    assert_eq!(upload(first), Err(ActionError::Unavailable));
    assert!(
        !serde_json::to_string(&host.snapshot())
            .unwrap()
            .contains("example.txt")
    );
    let reopened = open(&store);
    assert_eq!(
        call(&reopened, "messages", json!({"id":chat})).unwrap()["messages"],
        json!([receipt])
    );
    assert_eq!(
        call(
            &reopened,
            "attachment",
            json!({"id":chat,"messageId":1,"attachmentId":key(2),"offset":0})
        ),
        Ok(json!({"data":""}))
    );
    call(&reopened, "archive", json!({"id":chat,"archived":true})).unwrap();
    assert_eq!(
        call(&reopened, "upload", part(&chat, 3, 1, 0, b"x")),
        Err(ActionError::Forbidden)
    );
    call(&reopened, "archive", json!({"id":chat,"archived":false})).unwrap();
    call(&reopened, "upload", part(&chat, 3, 2, 0, b"x")).unwrap();
    assert_eq!(counts(&store), (1, 2));
    call(&reopened, "delete", json!({"id":chat})).unwrap();
    assert_eq!(counts(&store), (0, 0));
    assert_eq!(read(&chat, 1, 0), Err(ActionError::Unavailable));
}

#[test]
fn simultaneous_sends_can_consume_a_completed_upload_only_once() {
    let (store, host, chat) = setup();
    call(&host, "upload", part(&chat, 1, 1, 0, b"x")).unwrap();
    let revision = host.snapshot().revision;
    let barrier = std::sync::Barrier::new(2);
    let send = || {
        barrier.wait();
        call(&host, "send", json!({"id":chat,"attachments":[key(1)]}))
    };
    let results = std::thread::scope(|scope| {
        let other = scope.spawn(send);
        [send(), other.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert!(results.contains(&Err(ActionError::Unavailable)));
    assert_eq!(host.snapshot().revision, revision + 1);
    assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 1);
    assert_eq!(counts(&store), (0, 1));
}

#[test]
fn temporary_storage_reserves_declared_sizes_and_expires_before_send() {
    let (store, host, chat) = setup();
    let upload = |n, size| call(&host, "upload", part(&chat, n, size, 0, b"x"));
    let expire_all = || {
        store
            .with_connection(|db| db.execute("UPDATE temp.chat_uploads SET expires=0", []))
            .unwrap()
    };
    let memory: i64 = store
        .with_connection(|db| db.query_row("PRAGMA temp_store", [], |row| row.get(0)))
        .unwrap();
    assert_eq!(memory, 2);
    let persistent: bool = store
        .with_connection(|db| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM main.sqlite_schema WHERE name='chat_uploads')",
                [],
                |row| row.get(0),
            )
        })
        .unwrap();
    assert!(!persistent);
    for n in 0..MAX_RESERVED / MAX_ATTACHMENT_BYTES {
        upload(n, MAX_ATTACHMENT_BYTES).unwrap();
    }
    assert_eq!(upload(100, 1), Err(ActionError::Busy));
    expire_all();
    for n in 0..MAX_PENDING {
        upload(n, 1).unwrap();
    }
    assert_eq!(upload(MAX_PENDING, 1), Err(ActionError::Busy));
    let send = |count| {
        call(
            &host,
            "send",
            json!({"id":chat,"attachments":(0..count).map(key).collect::<Vec<_>>()}),
        )
    };
    assert_eq!(send(MAX_ATTACHMENTS + 1), Err(ActionError::InvalidPayload));
    expire_all();
    assert_eq!(send(MAX_ATTACHMENTS), Err(ActionError::Unavailable));
    for n in 0..MAX_ATTACHMENTS {
        upload(n, 1).unwrap();
    }
    assert_eq!(counts(&store), (MAX_ATTACHMENTS as i64, 0));
    send(MAX_ATTACHMENTS).unwrap();
    assert_eq!(counts(&store), (0, MAX_ATTACHMENTS as i64));
}

#[test]
fn aggregate_limit_and_failed_header_commit_preserve_pending_files_for_an_explicit_resend() {
    let (store, host, chat) = setup();
    let input = vec![b'a'; MAX_ATTACHMENT_BYTES];
    for (part_number, bytes) in input.chunks(CHUNK).enumerate() {
        call(
            &host,
            "upload",
            part(&chat, 1, input.len(), part_number * CHUNK, bytes),
        )
        .unwrap();
    }
    call(&host, "upload", part(&chat, 2, 1, 0, b"b")).unwrap();
    let before = host.snapshot();
    let send = |ids: Value| call(&host, "send", json!({"id":chat,"attachments":ids}));
    assert_eq!(
        send(json!([key(1), key(2)])),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(counts(&store), (2, 0));
    store
        .with_connection(|db| {
            db.execute_batch(
                "CREATE TABLE reject_attachments (enabled INTEGER);
                 INSERT INTO reject_attachments VALUES (1);
                 CREATE TRIGGER reject_header BEFORE UPDATE ON state
                 WHEN (SELECT enabled FROM reject_attachments)=1
                 BEGIN SELECT RAISE(ABORT, 'reject'); END;",
            )
        })
        .unwrap();
    assert_eq!(send(json!([key(1)])), Err(ActionError::Failed));
    assert_eq!(host.snapshot(), before);
    assert_eq!(counts(&store), (2, 0));
    store
        .with_connection(|db| db.execute("UPDATE reject_attachments SET enabled=0", []))
        .unwrap();
    let receipt = send(json!([key(1)])).unwrap();
    assert_eq!(receipt["attachments"][0]["size"], MAX_ATTACHMENT_BYTES);
    assert_eq!(counts(&store), (1, 1));
}
