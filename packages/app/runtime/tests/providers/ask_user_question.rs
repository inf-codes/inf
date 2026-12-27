use super::*;
use inf_codes_sync::Outcome;

const ID: &str = "ask-user-question";

// Only fixture constants are substituted. The child reads requests as data
// and never executes model input or needs a provider account.
const BRIDGE: &str = r#"
finish() {
    echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"done"},{"kind":"turn.boundary","status":"completed"}]}}'
    exit 0
}
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"supportsNativeUserQuestion":%NATIVE%}}}'
read -r session || exit 2
case "$session" in
    *'"name":"AskUserQuestion"'*) listed=yes ;;
    *) listed=no ;;
esac
thread=$(printf '%s' "$session" | sed -E 's/.*"threadId":"([^"]+)".*/\1/')
echo '{"id":2,"result":{"providerThreadId":"native"}}'
read -r start || exit 3
case "$session" in
    *'"method":"thread/resume"'*)
        case "$session$start" in *'"permissionMode":"full"'*) exit 4 ;; esac
        case "$start" in *Home*Blue*) finish ;; *) exit 5 ;; esac ;;
esac
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"active"}]}}'
if [ '%FLOW%' = native ]; then
    [ "$listed" = no ] || exit 6
    echo '{"id":90,"method":"interaction/request","params":{"providerThreadId":"native","turnId":"active","payload":{"kind":"user_question","questions":[{"id":"native","prompt":"Native?","allowFreeText":true}]}}}'
    read -r answer || exit 7
    case "$answer" in *user_answer*) finish ;; *) exit 8 ;; esac
fi
[ "$listed" = yes ] || exit 9
echo '{"id":91,"method":"item/tool/call","params":{"threadId":"'"$thread"'","providerThreadId":"native","turnId":%TURN%,"callId":"bad","tool":"AskUserQuestion","arguments":{"questions":[]}}}'
read -r error || exit 10
case "$error" in *'"success":false'*) ;; *) exit 11 ;; esac
echo '{"id":92,"method":"item/tool/call","params":{"threadId":"'"$thread"'","providerThreadId":"native","turnId":%TURN%,"callId":"good","tool":"AskUserQuestion","arguments":{"questions":[{"header":"Place","question":"Where?","options":[{"label":"Home","description":"Stay","preview":"**House**"},{"label":"Office","description":"Go out"}]},{"header":"Colors","question":"Which?","multiSelect":true,"options":[{"label":"Blue","description":"Cool","preview":"ignored"},{"label":"Red","description":"Warm"}]}]}}}'
case '%FLOW%' in
    idle) finish ;;
    disconnect) exit 12 ;;
    withdraw) echo '{"method":"notifications/cancelled","params":{"requestId":92}}'; finish ;;
esac
read -r response || exit 13
case "$response" in *'"id":92'*) ;; *) exit 14 ;; esac
case '%FLOW%' in
    answer)
        for field in '"success":true' 'Home; tomorrow' 'Blue, Red' 'annotations' 'notes' 'House' 'questions'; do
            case "$response" in *"$field"*) ;; *) exit 15 ;; esac
        done ;;
    dismiss|disable|expire)
        case "$response" in *'"success":false'*) ;; *) exit 16 ;; esac
        case "$response" in *%FLOW%*) ;; *) exit 17 ;; esac ;;
    *) exit 18 ;;
esac
finish
"#;

fn bridge(kind: Kind, flow: &str, native: bool) -> Server {
    let script = BRIDGE
        .replace("%NATIVE%", if native { "true" } else { "false" })
        .replace("%FLOW%", flow)
        .replace(
            "%TURN%",
            if kind == Kind::Codex {
                r#""active""#
            } else {
                "null"
            },
        );
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Question fixture".into(),
            kind,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script],
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    Server::in_memory_with_providers(Config::local(), engine).unwrap()
}

fn toggle(host: &Host, method: &str) -> Outcome {
    host.dispatch(action("plugins", method, json!({"id":ID})))
}

fn dismiss(id: &str, turn: &Value) -> Action {
    action(
        ID,
        "dismiss",
        json!({
            "id":id, "turnId":turn["id"], "questionId":turn["question"]["id"]
        }),
    )
}

fn reply(id: &str, turn: &Value) -> Action {
    let mut payload = dismiss(id, turn).payload;
    payload["answers"] = json!({
        "q0":{"selected":["q0o0"],"freeText":"tomorrow"},
        "q1":{"selected":["q1o0","q1o1"]}
    });
    providers("answer", payload)
}

#[test]
fn settings_only_accept_presets_on_an_enabled_installation() {
    let owner = server();
    let host = &owner.host;
    let configure = |value: Value| host.dispatch(action(ID, "configure", value));
    assert_eq!(host.snapshot().plugins[ID], json!({"timeoutMinutes":30}));
    for minutes in [30, 60, 240, 480, 1440, 4320, 10080] {
        let value = json!({"timeoutMinutes":minutes});
        assert_eq!(configure(value.clone()).unwrap(), value);
        assert_eq!(host.snapshot().plugins[ID], value);
    }
    for bad in [
        json!({"timeoutMinutes":0}),
        json!({"timeoutMinutes":59}),
        json!({"timeoutMinutes":"30"}),
        json!({"timeoutMinutes":60,"node":"other"}),
    ] {
        assert_eq!(configure(bad), Err(ActionError::InvalidPayload));
    }
    assert_eq!(toggle(host, "uninstall"), Err(ActionError::Protected));
    toggle(host, "disable").unwrap();
    assert!(configure(json!({"timeoutMinutes":30})).is_err());
    toggle(host, "enable").unwrap();
    assert_eq!(host.snapshot().plugins[ID]["timeoutMinutes"], 10080);
}

#[tokio::test]
async fn two_phones_share_the_card_but_only_one_answer_reaches_the_tool() {
    let owner = bridge(Kind::Codex, "answer", false);
    let host = &owner.host;
    let id = chat(host);
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(8), async {
        first.dispatch(send(&id, "from-phone")).await.unwrap();
        let turn = remote_turn(&second, &id, "waiting").await;
        let question = &turn["question"];
        assert_eq!(question["plugin"]["id"], ID);
        assert!(question["plugin"]["expiresAt"].is_u64());
        assert_eq!(
            question["questions"][0]["options"][0]["preview"],
            "**House**"
        );
        assert!(
            question["questions"][1]["options"][0]
                .get("preview")
                .is_none()
        );
        assert!(turn["permissions"].as_array().unwrap().is_empty());
        assert!(host.dispatch(reply("other", &turn)).is_err());
        for field in ["turnId", "questionId"] {
            let mut other = reply(&id, &turn);
            other.payload[field] = json!("foreign");
            assert!(host.dispatch(other).is_err());
        }
        for invalid in [
            json!({"selected":["q0o0","q0o1"]}),
            json!({"selected":["q1o0"]}),
            json!({"selected":[]}),
            json!({"selected":[],"freeText":" ".repeat(4097)}),
        ] {
            let mut bad = reply(&id, &turn);
            bad.payload["answers"]["q0"] = invalid;
            assert_eq!(host.dispatch(bad), Err(ActionError::InvalidPayload));
        }
        let (left, right) = tokio::join!(
            first.dispatch(reply(&id, &turn)),
            second.dispatch(reply(&id, &turn))
        );
        assert!(matches!(
            (left, right),
            (Ok(Value::Bool(true)), Err(_)) | (Err(_), Ok(Value::Bool(true)))
        ));
        let closed = remote_turn(&first, &id, "completed").await;
        assert!(closed["question"].is_null());
        assert!(host.dispatch(dismiss(&id, &turn)).is_err());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn dismiss_disable_and_rapid_reenable_end_only_the_pending_question() {
    for flow in ["dismiss", "disable"] {
        let owner = bridge(Kind::Pi, flow, false);
        let host = &owner.host;
        let id = chat(host);
        host.dispatch(send(&id, "open")).unwrap();
        let turn = wait(host, &id, "waiting").await;
        if flow == "dismiss" {
            assert_eq!(host.dispatch(dismiss(&id, &turn)).unwrap(), true);
        } else {
            toggle(host, "disable").unwrap();
            assert!(host.dispatch(dismiss(&id, &turn)).is_err());
            toggle(host, "enable").unwrap();
        }
        assert!(host.dispatch(reply(&id, &turn)).is_err());
        let done = wait(host, &id, "completed").await;
        assert_eq!(done["id"], turn["id"]);
        assert!(done["question"].is_null());
    }
}

#[tokio::test]
async fn timeout_belongs_to_the_open_card_and_cannot_be_extended_by_configuration() {
    let owner = bridge(Kind::Pi, "expire", false);
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "start")).unwrap();
    let turn = wait(host, &id, "waiting").await;
    host.dispatch(action(ID, "configure", json!({"timeoutMinutes":60})))
        .unwrap();
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(29 * 60)).await;
    tokio::task::yield_now().await;
    assert_eq!(
        host.snapshot().plugins["providers"]["turns"][&id]["question"],
        turn["question"]
    );
    tokio::time::advance(Duration::from_secs(61)).await;
    assert!(host.dispatch(reply(&id, &turn)).is_err());
    tokio::time::resume();
    let done = wait(host, &id, "completed").await;
    assert!(done["question"].is_null());
    assert_eq!(done["id"], turn["id"]);
}

#[tokio::test]
async fn native_questions_still_work_when_disabled_or_already_supported() {
    for (kind, native, disabled) in [
        (Kind::Pi, false, true),
        (Kind::Claude, false, false),
        (Kind::Codex, true, false),
    ] {
        let owner = bridge(kind, "native", native);
        let host = &owner.host;
        if disabled {
            toggle(host, "disable").unwrap();
        }
        let id = chat(host);
        host.dispatch(send(&id, "open")).unwrap();
        let turn = wait(host, &id, "waiting").await;
        assert!(turn["question"]["plugin"].is_null());
        assert!(host.dispatch(dismiss(&id, &turn)).is_err());
        let mut response = reply(&id, &turn);
        response.payload["answers"] = json!({"native":{"selected":[],"freeText":"yes"}});
        host.dispatch(response).unwrap();
        wait(host, &id, "completed").await;
    }
}

#[tokio::test]
async fn long_form_answers_survive_an_idle_turn_without_raising_client_message_limits() {
    let owner = bridge(Kind::Codex, "idle", false);
    let host = &owner.host;
    let id = chat(host);
    let mut direct = send(&id, "start");
    direct.payload["text"] = json!("x".repeat(4097));
    assert_eq!(
        host.dispatch(direct.clone()),
        Err(ActionError::InvalidPayload)
    );
    direct.payload["fromQuestion"] = json!(true);
    assert_eq!(host.dispatch(direct), Err(ActionError::InvalidPayload));
    host.dispatch(send(&id, "start")).unwrap();
    let turn = wait(host, &id, "completed").await;
    let mut response = reply(&id, &turn);
    let text = "Я".repeat(4096);
    response.payload["answers"]["q0"]["freeText"] = json!(format!("{text}x"));
    assert_eq!(
        host.dispatch(response.clone()),
        Err(ActionError::InvalidPayload)
    );
    response.payload["answers"]["q0"]["freeText"] = json!(text);
    host.dispatch(response).unwrap();
    wait(host, &id, "completed").await;
    let history = host
        .dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap();
    assert_eq!(
        history["messages"][2]["text"],
        format!("1. Home; {text}\n2. Blue, Red")
    );
}

#[tokio::test]
async fn idle_reply_resumes_once_with_default_rights_while_dismiss_stays_idle() {
    for submit in [true, false] {
        let owner = bridge(Kind::Codex, "idle", false);
        let host = &owner.host;
        let id = chat(host);
        let mut open = send(&id, "open");
        open.payload["permissionMode"] = json!("full");
        host.dispatch(open).unwrap();
        let turn = wait(host, &id, "completed").await;
        assert_eq!(turn["question"]["plugin"]["id"], ID);
        let response = if submit {
            reply(&id, &turn)
        } else {
            dismiss(&id, &turn)
        };
        assert_eq!(host.dispatch(response.clone()).unwrap(), true);
        assert!(host.dispatch(response).is_err());
        let done = wait(host, &id, "completed").await;
        assert!(done["question"].is_null());
        assert_eq!(done["id"] != turn["id"], submit);
        let history = host
            .dispatch(action("chats", "messages", json!({"id":id})))
            .unwrap();
        assert_eq!(
            history["messages"].as_array().unwrap().len(),
            if submit { 4 } else { 2 }
        );
    }
}

#[tokio::test]
async fn withdrawal_disconnection_and_turn_cancellation_leave_no_active_card() {
    for (flow, status) in [
        ("withdraw", "completed"),
        ("disconnect", "failed"),
        ("cancel", "cancelled"),
    ] {
        let owner = bridge(Kind::Acp, flow, false);
        let host = &owner.host;
        let id = chat(host);
        let receipt = host.dispatch(send(&id, "open")).unwrap();
        if flow == "cancel" {
            let turn = wait(host, &id, "waiting").await;
            host.dispatch(providers(
                "cancel",
                json!({"id":id,"turnId":receipt["turnId"]}),
            ))
            .unwrap();
            assert!(host.dispatch(reply(&id, &turn)).is_err());
        }
        let finished = wait(host, &id, status).await;
        assert!(finished["question"].is_null());
    }
}
