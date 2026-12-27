use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};

// A 1 x 1 PNG with an ancillary padding chunk. Repeating the aligned base64
// body keeps the fixture small while exercising lines over 4 MiB and a short
// final chunk. The child never reads a file or contacts a provider.
const NATIVE: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{}}'
read -r _ && read -r _ || exit 2
echo '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"native"}}}'
read -r _ || exit 3
echo '{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"active"}}}'
echo '{"method":"item/started","params":{"threadId":"foreign","turnId":"active","item":{"type":"imageGeneration","id":"other"}}}'
echo '{"method":"item/started","params":{"threadId":"native","turnId":"active","item":{"type":"imageGeneration","id":"private-id","status":"inProgress"}}}'
echo '{"jsonrpc":"2.0","id":99,"method":"item/commandExecution/requestApproval","params":{"threadId":"native","turnId":"active","command":"pause"}}'
read -r _ || exit 4
echo '{"method":"item/completed","params":{"threadId":"native","turnId":"active","item":{"type":"imageGeneration","id":"private-id","status":"completed","fileId":"private-file","savedPath":"/tmp/ignored","revisedPrompt":"Blue hills"}}}'
echo '{"method":"turn/completed","params":{"threadId":"native","turn":{"id":"active","status":"completed"}}}'
read -r request || exit 5
for field in 'thread/images/read' '"threadId":"native"' '"turnId":"active"' '"itemId":"private-id"' '"index":0'; do
    case "$request" in *"$field"*) ;; *) exit 6 ;; esac
done
printf '%s' '{"jsonrpc":"2.0","id":5,"result":{"result":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCADAAAXBhRGQA'
printf '%04194304d' 0
echo 'j7+feAAAAAtJREFUeNpjZPgPAAEFAQEnGONmAAAAAElFTkSuQmCC"}}'
"#;

fn image(chat: &str, turn: &Value, offset: usize) -> Action {
    providers(
        "image",
        json!({
            "id":chat, "turnId":turn, "imageId":"image-1", "offset":offset
        }),
    )
}

fn check_images(turn: &Value, expected: Value) {
    let rows = turn["activities"].as_array().unwrap();
    let expected = expected.as_array().unwrap();
    assert_eq!(rows.len(), expected.len());
    for (row, fields) in rows.iter().zip(expected) {
        for (key, value) in fields.as_object().unwrap() {
            assert_eq!(&row[key], value, "wrong {key}");
        }
    }
}

#[tokio::test]
async fn codex_stored_image_is_scoped_chunked_and_visible_without_answer_text() {
    let owner = server_with(Kind::Codex, NATIVE);
    let host = &owner.host;
    let id = chat(host);
    let other = chat(host);
    host.dispatch(send(&id, "draw")).unwrap();
    let waiting = wait(host, &id, "waiting").await;
    check_images(
        &waiting,
        json!([{"id":"image-1","kind":"imageGeneration","status":"generating"}]),
    );
    let turn = &waiting["id"];
    assert_eq!(
        host.dispatch(image(&id, turn, 0)),
        Err(ActionError::Unavailable)
    );
    host.dispatch(answer(&id, &waiting, true)).unwrap();
    let done = wait(host, &id, "completed").await;
    let details = host
        .dispatch(providers("details", json!({"id":id,"turnId":turn})))
        .unwrap();
    let rows = json!([{"kind":"imageGeneration","id":"image-1","status":"completed",
        "width":1,"height":1,"mimeType":"image/png","size":3145809,"prompt":"Blue hills"}]);
    check_images(&details, rows);
    assert_eq!(done["activities"], details["activities"]);
    assert_eq!(details["tools"], json!([]));
    let history = host
        .dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap();
    assert_eq!(history["messages"][1]["role"], "assistant");
    assert_eq!(history["messages"][1]["turnId"], *turn);
    assert_eq!(history["messages"][1]["text"], "");
    for item in [history, done, details] {
        let wire = item.to_string();
        assert!(!wire.contains("iVBOR") && !wire.contains("private-") && !wire.contains("/tmp/"));
        assert!(wire.len() < 4096);
    }
    let (_tasks, phone, _) = phones(&owner).await;
    let mut total = 0;
    for part in 0..9 {
        let response = timeout(
            Duration::from_secs(5),
            phone.dispatch(image(&id, turn, total)),
        )
        .await
        .unwrap()
        .unwrap();
        let data = STANDARD.decode(response["data"].as_str().unwrap()).unwrap();
        assert_eq!(data.len(), if part == 8 { 81 } else { 384 * 1024 });
        if part == 0 {
            assert!(data.starts_with(b"\x89PNG\r\n\x1a\n"));
        }
        if part == 8 {
            assert!(data.ends_with(b"IEND\xaeB\x60\x82"));
        }
        total += data.len();
    }
    assert_eq!(total, 3145809);
    assert_eq!(
        host.dispatch(image(&id, turn, total)),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        host.dispatch(image(&other, turn, 0)),
        Err(ActionError::Unavailable)
    );
    let mut malformed = image(&id, turn, 0);
    malformed.payload["path"] = json!("ignored");
    assert_eq!(host.dispatch(malformed), Err(ActionError::InvalidPayload));
    host.dispatch(action("chats", "delete", json!({"id":id})))
        .unwrap();
    assert_eq!(
        host.dispatch(image(&id, turn, 0)),
        Err(ActionError::Unavailable)
    );
}

const BRIDGE_IMAGES: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"fork":"tip"}}}'
read -r method || exit 2
case "$method" in
    *thread/fork*) echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"child"}}'; exit ;;
    *thread/start*|*thread/resume*) echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"root"}}' ;;
    *) exit 3 ;;
esac
read -r _ || exit 4
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"active"},{"kind":"item.open","providerTurnId":"active","key":{"providerItemId":"private-child","parentRef":"delegate"},"item":{"type":"imageGeneration"}},{"kind":"item.open","providerTurnId":"different","key":{"providerItemId":"private-other"},"item":{"type":"imageGeneration"}}]}}'
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.open","providerTurnId":"active","key":{"providerItemId":"private-one"},"item":{"type":"imageGeneration","prompt":"Sunset"}},{"kind":"item.close","providerTurnId":"active","key":{"providerItemId":"private-two"},"status":"failed","item":{"type":"imageGeneration","error":"private-error"}}]}}'
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.close","providerTurnId":"active","key":{"providerItemId":"private-one"},"status":"completed","item":{"type":"imageGeneration","result":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}},{"kind":"item.textDelta","channel":"agentMessage","text":"Done"},{"kind":"turn.boundary","status":"completed"}]}}'
"#;

#[tokio::test]
async fn bridge_images_have_distinct_statuses_and_follow_only_copied_turns() {
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Test bridge".into(),
            kind: Kind::Codex,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), BRIDGE_IMAGES.into()],
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    let owner = Server::in_memory_with_providers(Config::local(), engine).unwrap();
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "first")).unwrap();
    let first = wait(host, &id, "completed").await;
    host.dispatch(send(&id, "second")).unwrap();
    let second = wait(host, &id, "completed").await;
    let details = host
        .dispatch(providers("details", json!({"id":id,"turnId":second["id"]})))
        .unwrap();
    check_images(
        &details,
        json!([
            {"kind":"imageGeneration","id":"image-1","status":"completed","prompt":"Sunset",
             "size":68,"width":1,"height":1,"mimeType":"image/png"},
            {"kind":"imageGeneration","id":"image-2","status":"failed"}
        ]),
    );
    assert_eq!(details["tools"], json!([]));
    assert!(!details.to_string().contains("private-"));
    let branch = host
        .dispatch(providers(
            "fork",
            json!({
                "id":id,"turnId":second["id"],"requestId":"fork","title":"Branch"
            }),
        ))
        .unwrap();
    let child = branch["id"].as_str().unwrap();
    let fork = wait(host, child, "completed").await;
    let original = host.dispatch(image(&id, &second["id"], 0)).unwrap();
    assert_eq!(
        host.dispatch(image(child, &second["id"], 0)),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        host.dispatch(image(&id, &fork["id"], 0)),
        Err(ActionError::Unavailable)
    );
    host.dispatch(action("chats", "delete", json!({"id":id})))
        .unwrap();
    assert_eq!(
        host.dispatch(image(child, &first["id"], 0)).unwrap(),
        original
    );
    assert_eq!(
        host.dispatch(image(child, &fork["id"], 0)).unwrap(),
        original
    );
    assert_eq!(
        host.dispatch(image(&id, &first["id"], 0)),
        Err(ActionError::Unavailable)
    );
}
