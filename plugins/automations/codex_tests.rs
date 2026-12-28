use super::*;

// A Monday, 08:00 UTC. The scheduler clock advances only via explicit ticks.
const START: i64 = 1_736_150_400_000;
const GREETING: &str = "\u{43f}\u{440}\u{438}\u{432}\u{435}\u{442}";
const ASTRA: &str = "gpt-6.3-astra";

fn greeting() -> Value {
    json!({
        "title":"Greeting","timezone":"UTC","target":"source",
        "schedule":{"kind":"delay","minutes":2},
        "steps":[format!("Reply here with exactly {GREETING}")]
    })
}

fn pipeline() -> Value {
    json!({
        "title":"Weekday check","timezone":"UTC","target":"new",
        "schedule":{"kind":"cron","expression":"0 9 * * 1-5"},
        "steps":["Review the example build","Report the result"]
    })
}

async fn send(owner: &Node, chat: &str, model: &str, text: &str) -> Value {
    let turn = call(&owner.host, "providers", "send", json!({
        "id":chat, "requestId":new_id().unwrap(), "provider":"fixture", "model":model, "text":text
    })).unwrap()["turnId"].clone();
    owner.wait(chat, "status", "completed").await;
    json!({"source":chat,"turnId":turn})
}

fn confirm(store: &Store, owner: &Node, mut request: Value, plan: &Value, at: i64) -> Value {
    let card = owner.action("proposal", request.clone());
    assert_eq!(card["confirmed"], false);
    assert_eq!(card["body"], plan.to_string());
    let saved = request.clone();
    request["proposal"] = json!(true);
    request["plan"] = plan.clone();
    let receipt = create(store, &owner.host, request.clone(), at).unwrap();
    // A replay of this exact confirmation must only return the first receipt.
    assert_eq!(owner.action("create", request), receipt);
    assert_eq!(owner.action("proposal", saved)["confirmed"], true);
    receipt
}

async fn exercise(store: Arc<Store>, agent: Engine) {
    let open = || Node::with_agent(store.clone(), agent.clone());
    let owner = open();
    let source = owner.chat(None);
    let unrelated = owner.chat(None);
    let prompt = format!("In two minutes send {GREETING} to this chat.");
    let proposal = send(&owner, &source, ASTRA, &prompt).await;
    assert_eq!(owner.action("list", Value::Null), json!([]));
    let mut other = proposal.clone();
    other["source"] = json!(unrelated);
    assert_eq!(
        call(&owner.host, ID, "proposal", other),
        Err(ActionError::Unavailable)
    );
    let receipt = confirm(&store, &owner, proposal, &greeting(), START);
    let due = START + 120_000;
    assert_eq!(receipt["nextAt"], due);
    let task = owner.task();
    assert_eq!(task["id"], receipt["id"]);
    assert_eq!(task["plan"], greeting());
    owner.tick(due - 1);
    assert_eq!(owner.messages(&source).as_array().unwrap().len(), 2);
    owner.tick(due);
    owner.wait(&source, "status", "completed").await;
    owner.tick(due + 1);
    assert!(owner.task()["nextAt"].is_null());
    drop(owner);

    let owner = open();
    owner.tick(due + 2);
    let messages = owner.messages(&source);
    assert_eq!(messages.as_array().unwrap().len(), 4);
    assert_eq!(messages[2]["text"], greeting()["steps"][0]);
    assert_eq!(messages[3]["role"], "assistant");
    assert_eq!(messages[3]["text"], GREETING);
    assert_eq!(owner.messages(&unrelated), json!([]));
    let details = call(
        &owner.host,
        "providers",
        "details",
        json!({"id":source,"turnId":messages[1]["turnId"]}),
    )
    .unwrap();
    assert_eq!(details["provider"], "fixture");
    assert_eq!(details["providerKind"], "codex");

    let proposal = send(&owner, &source, ASTRA, "Review the example build and then report the result in a new chat at 09:00 UTC every weekday.").await;
    let receipt = confirm(&store, &owner, proposal, &pipeline(), due + 3);
    let due = START + 3_600_000;
    assert_eq!(receipt["nextAt"], due);
    let task = |owner: &Node| {
        let list = owner.action("list", Value::Null);
        let rows = list.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        rows.iter()
            .find(|t| t["id"] == receipt["id"])
            .unwrap()
            .clone()
    };
    owner.tick(due);
    let target = task(&owner)["active"]["chatId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(target, source);
    assert_ne!(target, unrelated);
    owner.wait(&target, "status", "completed").await;
    owner.tick(due + 1);
    owner.wait(&target, "status", "completed").await;
    owner.tick(due + 2);
    drop(owner);

    let owner = open();
    owner.tick(due + 3);
    let messages = owner.messages(&target);
    assert_eq!(messages.as_array().unwrap().len(), 4);
    assert_eq!(messages[0]["text"], pipeline()["steps"][0]);
    assert_eq!(messages[1]["text"], "Checked");
    assert_eq!(messages[2]["text"], pipeline()["steps"][1]);
    assert_eq!(messages[3]["text"], "Reported");
    assert_eq!(task(&owner)["recent"][0]["status"], "completed");
    assert_eq!(task(&owner)["nextAt"], due + 86_400_000);
    assert_eq!(owner.messages(&source).as_array().unwrap().len(), 6);
    assert_eq!(owner.messages(&unrelated), json!([]));

    // Start an old session with no Inf tool. Neither a provider hint nor an
    // untrusted block can authorize scheduling, even after re-enablement.
    owner.toggle("disable");
    let disabled = send(&owner, &source, ASTRA, "Review the previous greeting only").await;
    let old = owner.chat(None);
    let external = send(&owner, &old, "gpt-5.5", "Inspect the example only").await;
    owner.toggle("enable");
    assert!(
        owner.messages(&old)[1]["text"]
            .as_str()
            .unwrap()
            .contains("display_automation")
    );
    assert_eq!(
        call(&owner.host, ID, "proposal", external),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(&owner.host, ID, "proposal", disabled),
        Err(ActionError::Unavailable)
    );
    let count = owner.action("list", Value::Null);
    let legacy = send(&owner, &old, "gpt-5.5", &prompt).await;
    assert_eq!(owner.messages(&old).as_array().unwrap().len(), 4);
    assert_eq!(owner.action("list", Value::Null), count);
    confirm(&store, &owner, legacy, &greeting(), due + 4);
}

#[tokio::test]
async fn a_provider_display_hint_never_becomes_a_second_local_proposal() {
    let owner = Node::memory();
    let payload = json!({"display_automation":{"automation_id":"Automation_Synthetic"}});
    for hint in [
        format!("genui {payload}"),
        format!("genui\t{payload}"),
        format!("\u{e200}genui\u{e202}{payload}\u{e201}"),
    ] {
        let mut offer = agent::Offer::default();
        offer
            .instructions(&owner.host, "Review a greeting")
            .unwrap();
        let draft = offer.propose(&owner.host, greeting()).unwrap();
        assert_eq!(draft["scheduled"], false);
        assert!(offer.propose(&owner.host, greeting()).is_err());
        let original = format!("Provider response.\n\n{hint}\n");
        let mut answer = original.clone();
        assert!(offer.finish(&owner.host, &mut answer).is_none());
        assert_eq!(answer, original);
    }
    assert_eq!(owner.action("list", Value::Null), json!([]));
}

#[tokio::test]
async fn scheduler_trace_requires_confirmation_and_preserves_destinations() {
    let fallback = format!("```automations\n{}\n```", greeting());
    let script = include_str!("fixtures/scheduler.sh")
        .replace("%FALLBACK%", &json!(fallback).to_string())
        .replace("%GREETING%", &greeting().to_string())
        .replace("%PIPELINE%", &pipeline().to_string())
        .replace("%WORD%", &json!(GREETING).to_string());
    exercise(
        Arc::new(Store::memory().unwrap()),
        Engine::new(configured(Kind::Codex, script)).unwrap(),
    )
    .await;
}

#[cfg(target_os = "macos")]
#[path = "fixtures/codex.rs"]
mod installed;
