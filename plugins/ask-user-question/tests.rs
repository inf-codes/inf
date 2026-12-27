use super::*;

fn input() -> Value {
    json!({"questions":[{
        "question":"Where?",
        "header":"Place",
        "options":[
            {"label":"Home","description":"Stay","preview":"  **House**  "},
            {"label":"Office","description":"Travel"}
        ]
    }]})
}

fn parse_form(value: Value) -> Result<Question, &'static str> {
    let pending = Pending {
        id: ID,
        expires_at: 123,
        deadline: Instant::now(),
        installation: (1, "test".into()),
    };
    contract::parse("form".into(), value, pending)
}

#[test]
fn return_labels_with_the_selected_preview_and_note_or_a_standalone_response() {
    let mut args = input();
    args["questions"][0]["question"] = json!("__proto__");
    let question = parse_form(args).unwrap();
    let selected =
        serde_json::from_value(json!({"q0":{"selected":["q0o0"],"freeText":"  morning  "}}))
            .unwrap();
    let result = contract::result(&question, &selected);
    assert_eq!(result["answers"], json!({"__proto__":"Home; morning"}));
    assert_eq!(
        result["annotations"],
        json!({"__proto__":{"preview":"**House**","notes":"morning"}})
    );
    assert_eq!(result["questions"][0]["multiSelect"], false);
    assert!(result.get("response").is_none());
    assert!(!result.to_string().contains("q0o0"));
    let custom =
        serde_json::from_value(json!({"q0":{"selected":[],"freeText":"Elsewhere"}})).unwrap();
    let result = contract::result(&question, &custom);
    assert_eq!(result["answers"], json!({"__proto__":"Elsewhere"}));
    assert_eq!(result["response"], "Elsewhere");
    assert!(result.get("annotations").is_none());
    let mut multi = input();
    multi["questions"][0]["multiSelect"] = json!(true);
    let result = contract::result(&parse_form(multi).unwrap(), &selected);
    assert!(!result.to_string().contains("preview"));
}

#[test]
fn validate_whole_forms_before_showing_any_field() {
    for (path, bad) in [
        ("/questions", json!([])),
        ("/questions/0/question", json!("  ")),
        ("/questions/0/header", json!("")),
        ("/questions/0/options/0/label", json!(" Office ")),
        ("/questions/0/options/0/description", json!("   ")),
        ("/questions/0/options/0/preview", json!("🟢".repeat(2049))),
        (
            "/questions/0/options/1/description",
            json!("x".repeat(60 * 1024)),
        ),
        (
            "/questions/0/options",
            json!([input()["questions"][0]["options"][0]]),
        ),
    ] {
        let mut args = input();
        *args.pointer_mut(path).unwrap() = bad;
        assert!(parse_form(args).is_err(), "{path}");
    }
    let mut args = input();
    args["questions"][0]["options"][0]["preview"] = json!("🟢".repeat(2048));
    assert!(parse_form(args).is_ok());
    let mut args = input();
    args["questions"][0]["id"] = json!("permission");
    assert!(parse_form(args).is_err());
    let mut args = input();
    args["threadId"] = json!("elsewhere");
    assert!(parse_form(args).is_err());
    let field = &input()["questions"][0];
    assert!(parse_form(json!({"questions":[field,field]})).is_err());
    let mut fields = vec![];
    for index in 0..11 {
        let mut next = field.clone();
        next["question"] = json!(format!("Choice {index}?"));
        fields.push(next);
    }
    assert!(parse_form(json!({"questions":&fields[..10]})).is_ok());
    assert!(parse_form(json!({"questions":fields})).is_err());
}
