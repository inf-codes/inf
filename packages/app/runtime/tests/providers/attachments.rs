use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};

const CHUNK: usize = 384 * 1024;
const IMAGE: &str = "954b2b5f-faef-4bd7-a6d3-961fb63f6ebf";
const TEXT: &str = "c97cd9d6-6415-4752-9053-753656dd848a";
const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn upload(id: &str, key: &str, size: usize, offset: usize, data: &[u8]) -> Action {
    let (name, mime) = if key == IMAGE {
        ("image.png", "image/png")
    } else {
        ("notes.txt", "text/plain")
    };
    action(
        "chats",
        "upload",
        json!({"id":id,"uploadId":key,"name":name,"mimeType":mime,"size":size,
        "offset":offset,"data":STANDARD.encode(data)}),
    )
}

fn read(id: &str, message: i64, key: &str, offset: usize) -> Action {
    action(
        "chats",
        "attachment",
        json!({"id":id,"messageId":message,"attachmentId":key,"offset":offset}),
    )
}

#[tokio::test]
async fn trusted_phones_exchange_multiple_chunks_without_publishing_attachment_data() {
    let owner = server();
    let host = &owner.host;
    let id = chat(host);
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(12), async {
        let before = host.snapshot();
        let data = "abф".repeat(CHUNK / 2 + 21).into_bytes();
        for (number, part) in data.chunks(CHUNK).enumerate() {
            let offset = number * CHUNK;
            let response = first
                .dispatch(upload(&id, TEXT, data.len(), offset, part))
                .await
                .unwrap();
            assert_eq!(response["offset"], offset + part.len());
        }
        assert_eq!(host.snapshot(), before);
        let receipt = first
            .dispatch(action(
                "chats",
                "send",
                json!({"id":id,"attachments":[TEXT]}),
            ))
            .await
            .unwrap();
        assert_eq!(
            receipt["attachments"],
            json!([
                {"id":TEXT,"name":"notes.txt","mimeType":"text/plain","size":data.len()}
            ])
        );
        let snapshot = second
            .subscribe()
            .wait_for(|state| state.as_ref().is_some_and(|s| s.revision > before.revision))
            .await
            .unwrap()
            .clone()
            .unwrap();
        assert_eq!(snapshot.revision, before.revision + 1);
        assert_eq!(snapshot.plugins["chats"][0]["messageCount"], 1);
        let wire = serde_json::to_string(&snapshot).unwrap();
        assert!(!wire.contains(TEXT) && !wire.contains("notes.txt") && !wire.contains("abф"));
        let page = second
            .dispatch(action("chats", "messages", json!({"id":id})))
            .await
            .unwrap();
        assert_eq!(page["messages"], json!([receipt]));
        for (number, expected) in data.chunks(CHUNK).enumerate() {
            let reply = second
                .dispatch(read(&id, 1, TEXT, number * CHUNK))
                .await
                .unwrap();
            let bytes = STANDARD.decode(reply["data"].as_str().unwrap()).unwrap();
            assert_eq!(bytes.len(), expected.len());
            assert!(bytes == expected);
        }
        first
            .dispatch(action("chats", "delete", json!({"id":id})))
            .await
            .unwrap();
        assert_eq!(
            second.dispatch(read(&id, 1, TEXT, 0)).await,
            Err(ActionError::Unavailable)
        );
    })
    .await
    .unwrap();
}

// The mock checks the image and text order on both turns. An explicit retry
// resumes the original provider session and can be forked independently.
const BRIDGE_ATTACHMENTS: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"fork":"tip"}}}'
read -r method || exit 2
case "$method" in
    *thread/fork*origin*) echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"branch"}}'; exit ;;
    *thread/start*) mode=first ;;
    *thread/resume*origin*) mode=retry ;;
    *) exit 3 ;;
esac
echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"origin"}}'
read -r input || exit 4
case "$input" in
    *'data:image/png;base64,iVBOR'*'notes.txt'*'sample payload'*) ;;
    *) exit 5 ;;
esac
case "$input" in
    *'"source":"skill"'*'$review'*) ;;
    *'$review'*) exit 6 ;;
esac
if [ "$mode" = first ]; then
    request=${input#*'"id":'}
    request=${request%%,*}
    printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":"image_input_unsupported"}}\n' "$request"
else
    echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"received both"},{"kind":"turn.boundary","status":"completed"}]}}'
fi
"#;

#[tokio::test]
async fn identifiers_order_receipts_retry_and_fork_are_bound_to_the_source_message() {
    check_attachment_retry(false).await;
}

#[tokio::test]
async fn concurrency_limit_reloads_ordered_attachments_for_a_queued_retry() {
    check_attachment_retry(true).await;
}

async fn check_attachment_retry(pause: bool) {
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Attachment probe".into(),
            kind: Kind::Pi,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), BRIDGE_ATTACHMENTS.into()],
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    let owner = Server::in_memory_with_providers(Config::local(), engine).unwrap();
    let host = &owner.host;
    let id = chat(host);
    let other = chat(host);
    let bytes = STANDARD.decode(PNG).unwrap();
    let text = b"sample payload";
    host.dispatch(upload(&id, TEXT, text.len(), 0, text))
        .unwrap();
    host.dispatch(upload(&id, IMAGE, bytes.len(), 0, &bytes))
        .unwrap();
    let send = |keys: Value| {
        let mut payload =
            json!({"id":id,"requestId":"initial","provider":"test","attachments":keys});
        if pause {
            payload["text"] = json!("$review");
            payload["skills"] = json!([{"name":"review","start":0}]);
        }
        providers("send", payload)
    };
    let original = send(json!([IMAGE, TEXT]));
    let receipt = host.dispatch(original.clone()).unwrap();
    assert_eq!(receipt["attachments"][0]["id"], IMAGE);
    assert_eq!(receipt["attachments"][1]["id"], TEXT);
    let failed = wait(host, &id, "failed").await;
    assert_eq!(failed["error"], "image_input_unsupported");
    assert!(failed.get("skills").is_none());
    if pause {
        assert_eq!(receipt["text"], "$review");
        let mut changed = original.clone();
        changed.payload["skills"] = json!([]);
        assert_eq!(host.dispatch(changed), Err(ActionError::InvalidPayload));
    }
    assert_eq!(host.dispatch(original.clone()), Ok(receipt.clone()));
    assert_eq!(
        host.dispatch(send(json!([TEXT, IMAGE]))),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        host.dispatch(send(json!([IMAGE]))),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        host.dispatch(read(&other, 1, IMAGE, 0)),
        Err(ActionError::Unavailable)
    );
    let retry = |chat: &str| {
        providers(
            "retry",
            json!({"id":chat,"requestId":"retry","turnId":failed["id"]}),
        )
    };
    assert_eq!(host.dispatch(retry(&other)), Err(ActionError::Unavailable));
    if pause {
        host.dispatch(action(
            "concurrency-limit",
            "update",
            json!({"globalLimit":0}),
        ))
        .unwrap();
    }
    let next = host.dispatch(retry(&id)).unwrap();
    if pause {
        let queued = wait(host, &id, "queued").await;
        assert_eq!(queued["id"], next["turnId"]);
        assert!(!queued.to_string().contains("sample payload"));
        assert_eq!(host.dispatch(retry(&id)), Ok(next.clone()));
        host.dispatch(action(
            "concurrency-limit",
            "update",
            json!({"globalLimit":null}),
        ))
        .unwrap();
    }
    let completed = wait(host, &id, "completed").await;
    assert_eq!(host.dispatch(retry(&id)), Ok(next.clone()));
    assert_eq!(host.dispatch(original), Ok(receipt.clone()));
    assert_eq!(next["attachments"], receipt["attachments"]);
    assert_eq!(next["id"], 2);
    if pause {
        assert_eq!(next["text"], "$review");
    }
    let branch = host
        .dispatch(providers(
            "fork",
            json!({
                "id":id, "turnId":completed["id"],
                "requestId":"branch", "title":"Independent"
            }),
        ))
        .unwrap();
    let child = branch["id"].as_str().unwrap();
    wait(host, child, "completed").await;
    let delete = |chat: &str| {
        host.dispatch(action("chats", "delete", json!({"id":chat})))
            .unwrap()
    };
    delete(&id);
    let page = host
        .dispatch(action("chats", "messages", json!({"id":child})))
        .unwrap();
    assert_eq!(page["messages"].as_array().unwrap().len(), 3);
    assert_eq!(page["messages"][2]["text"], "received both");
    assert!(page["messages"][2].get("attachments").is_none());
    for message in [1, 2] {
        assert_eq!(
            host.dispatch(read(child, message, IMAGE, 0)).unwrap()["data"],
            PNG
        );
        assert_eq!(
            host.dispatch(read(child, message, TEXT, 0)).unwrap()["data"],
            STANDARD.encode(text)
        );
        assert_eq!(
            host.dispatch(read(&id, message, IMAGE, 0)),
            Err(ActionError::Unavailable)
        );
    }
    delete(child);
    assert_eq!(
        host.dispatch(read(child, 1, IMAGE, 0)),
        Err(ActionError::Unavailable)
    );
}

#[tokio::test]
async fn image_only_prompt_with_an_incompatible_acp_agent_has_a_persisted_error() {
    let owner = server();
    let host = &owner.host;
    let id = chat(host);
    let bytes = STANDARD.decode(PNG).unwrap();
    host.dispatch(upload(&id, IMAGE, bytes.len(), 0, &bytes))
        .unwrap();
    let receipt = host
        .dispatch(providers(
            "send",
            json!({"id":id,"requestId":"image-only",
        "provider":"test","text":"","attachments":[IMAGE]}),
        ))
        .unwrap();
    assert_eq!(
        wait(host, &id, "failed").await["error"],
        "image_input_unsupported"
    );
    let details = host
        .dispatch(providers(
            "details",
            json!({"id":id,"turnId":receipt["turnId"]}),
        ))
        .unwrap();
    assert_eq!(details["error"], "image_input_unsupported");
    assert_eq!(host.dispatch(read(&id, 1, IMAGE, 0)).unwrap()["data"], PNG);
}
