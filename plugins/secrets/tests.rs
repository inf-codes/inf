use super::*;
use crate::Server;
use inf_codes_providers::{Config as ProviderConfig, Engine};
use inf_codes_sync::{Action, Config};
use std::{fs, path::PathBuf};

fn workspace() -> PathBuf {
    tempfile::Builder::new()
        .prefix("inf-codes-secrets-")
        .tempdir()
        .unwrap()
        .keep()
        .canonicalize()
        .unwrap()
}

fn run(host: &Host, plugin: &str, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

fn setup() -> (Arc<Host>, PathBuf, String) {
    let dir = workspace();
    let engine = Engine::new(ProviderConfig {
        cwd: Some(dir.clone()),
        builtins: false,
        ..Default::default()
    })
    .unwrap();
    let host = Server::in_memory_with_providers(Config::local(), engine)
        .unwrap()
        .host;
    let chat = run(&host, "chats", "create", json!({"title":"Test"})).unwrap();
    (host, dir, chat["id"].as_str().unwrap().to_string())
}

fn request(chat: &str) -> Value {
    json!({
        "chatId":chat, "names":["FIRST","SECOND"], "writeEnv":"config/.env.local",
        "purpose":"Test fixture", "describe":{"SECOND":"Second value"}
    })
}

fn ticket(host: &Host, chat: &str) -> Value {
    let reply = run(host, "secrets", "request", request(chat)).unwrap();
    assert_eq!(reply["requestId"].as_str().unwrap().len(), 32);
    json!({"chatId":chat, "requestId":reply["requestId"]})
}

fn submit(host: &Host, mut ticket: Value, values: Value) -> Outcome {
    ticket["values"] = values;
    run(host, "secrets", "submit", ticket)
}

#[test]
fn edits_preserve_comments_bom_crlf_order_and_literal_values() {
    let names = [
        "B".to_owned(),
        "A".to_owned(),
        "C".to_owned(),
        "EMPTY".to_owned(),
    ];
    let src =
        "\u{feff} export A \t= old#part  # keep\r\nB='same'\r\n# text\nOTHER=1\r\nEMPTY= # fine";
    let versions = dotenv::version(src, &names).unwrap();
    let values = [
        ("A".into(), " #$=quoted ".into()),
        ("B".into(), "same".into()),
        ("C".into(), "it's ok".into()),
        ("EMPTY".into(), "🥑".into()),
    ]
    .into();
    let edit = dotenv::reconcile(src, &names, &values, &versions).unwrap();
    assert_eq!((edit.added, edit.updated, edit.unchanged), (1, 2, 1));
    assert_eq!(
        edit.content,
        "\u{feff} export A \t= ' #$=quoted '  # keep\r\nB='same'\r\n# text\nOTHER=1\r\nEMPTY= '🥑' # fine\r\nC=\"it's ok\"\r\n"
    );
    let current = dotenv::version(&edit.content, &names).unwrap();
    let again = dotenv::reconcile(&edit.content, &names, &values, &current).unwrap();
    assert_eq!(again.unchanged, 4);
    assert_eq!(again.content, edit.content);
}

#[test]
fn ambiguous_assignments_and_unrepresentable_values_are_rejected() {
    let names = ["KEY".to_string()];
    for text in [
        "KEY=one\nexport KEY = two\n",
        "KEY=one\nKEY: two\n",
        "A=\"one\nKEY=two\nthree\"",
        "B='open\nKEY=new",
        "KEY=old\rKEY=new",
        "A=\0",
        "A=\u{60}a\nKEY=b\u{60}",
    ] {
        assert_eq!(dotenv::version(text, &names), Err(Error::Ambiguous));
    }
    let version = dotenv::version("X=1\nX=2", &names).unwrap();
    for invalid in ["", "a\nb", "a\rb", "a\0b", "$'\"#", &"я".repeat(8193)] {
        let values = [("KEY".into(), invalid.into())].into();
        assert!(matches!(
            dotenv::reconcile("", &names, &values, &version),
            Err(Error::InvalidValue)
        ));
    }
}

#[test]
fn write_rechecks_authorization_after_staging_and_keeps_the_original_file() {
    let dir = workspace();
    let path = dir.join(".env");
    fs::write(&path, "ONE=old\n").unwrap();
    let names = ["ONE".to_owned()];
    let values = [("ONE".to_owned(), "new".to_owned())].into();
    let file = Destination::prepare(dir, path.to_str().unwrap(), &names).unwrap();
    let permitted = std::cell::Cell::new(true);
    let result = file.write(&names, &values, || permitted.replace(false).then_some(()));
    assert!(matches!(result, Err(Error::Conflict)));
    assert_eq!(fs::read_to_string(path).unwrap(), "ONE=old\n");
}

#[tokio::test]
async fn one_shot_write_returns_only_metadata_and_never_uses_chat_history() {
    let (host, dir, chat) = setup();
    let path = dir.join("config/.env.local");
    let key = ticket(&host, &chat);
    assert!(!dir.join("config").exists());
    assert_eq!(
        host.snapshot().plugins["secrets"],
        json!({&chat:&key["requestId"]})
    );
    assert_eq!(
        run(&host, "secrets", "request", request(&chat)),
        Err(ActionError::Busy)
    );
    let form = run(&host, "secrets", "details", key.clone()).unwrap();
    assert_eq!(form["path"], json!(dunce::simplified(&path)));
    assert_eq!(
        form["fields"],
        json!([
            {"name":"FIRST","description":null}, {"name":"SECOND","description":"Second value"}
        ])
    );
    let mut other = key.clone();
    other["chatId"] = json!("different");
    assert_eq!(
        run(&host, "secrets", "details", other.clone()),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        run(&host, "secrets", "cancel", other),
        Err(ActionError::Unavailable)
    );
    let good = json!({"FIRST":"sample-value-x","SECOND":"sample-value-y"});
    for bad in [
        json!({"FIRST":"one"}),
        json!({"FIRST":"one","SECOND":""}),
        json!({"FIRST":"one","SECOND":"a\nb"}),
        json!({"FIRST":"one","SECOND":"two","THIRD":"three"}),
    ] {
        assert_eq!(
            submit(&host, key.clone(), bad),
            Err(ActionError::InvalidPayload)
        );
        assert!(!path.exists());
    }
    assert_eq!(
        run(&host, "secrets", "status", key.clone()).unwrap()["status"],
        "pending"
    );
    let result = submit(&host, key.clone(), good.clone()).unwrap();
    assert_eq!(
        result,
        json!({"status":"written","result":{
            "path":dunce::simplified(&path),"names":["FIRST","SECOND"],"added":2,"updated":0,"unchanged":0
        }})
    );
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "FIRST='sample-value-x'\nSECOND='sample-value-y'\n"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    assert_eq!(
        run(&host, "secrets", "status", key.clone()).unwrap(),
        result
    );
    assert_eq!(
        submit(&host, key.clone(), good),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        run(&host, "secrets", "details", key),
        Err(ActionError::Unavailable)
    );
    let snapshot = host.snapshot();
    assert_eq!(snapshot.plugins["secrets"], json!({}));
    assert_eq!(snapshot.plugins["chats"][0]["messageCount"], 0);
    let public = serde_json::to_string(&snapshot).unwrap();
    for private in [
        "sample-value-",
        "Second value",
        ".env.local",
        "Test fixture",
    ] {
        assert!(!public.contains(private));
    }
}

#[tokio::test]
async fn disable_reenable_archive_and_cancel_revoke_open_forms() {
    let (host, dir, chat) = setup();
    let id = json!({"id":"secrets"});
    assert!(agent::instructions(&host).is_some());
    let key = ticket(&host, &chat);
    run(&host, "plugins", "disable", id.clone()).unwrap();
    assert!(agent::instructions(&host).is_none());
    for name in ["request", "details", "status", "submit", "cancel"] {
        assert_eq!(
            run(&host, "secrets", name, Value::Null),
            Err(ActionError::Unavailable)
        );
    }
    assert_eq!(
        run(&host, "plugins", "uninstall", id.clone()),
        Err(ActionError::Protected)
    );
    run(&host, "plugins", "enable", id).unwrap();
    assert_eq!(
        submit(&host, key, json!({"FIRST":"a","SECOND":"b"})),
        Err(ActionError::Unavailable)
    );
    let key = ticket(&host, &chat);
    run(&host, "secrets", "cancel", key.clone()).unwrap();
    assert_eq!(
        run(&host, "secrets", "status", key).unwrap()["status"],
        "cancelled"
    );
    let key = ticket(&host, &chat);
    run(
        &host,
        "chats",
        "archive",
        json!({"id":chat,"archived":true}),
    )
    .unwrap();
    assert_eq!(
        submit(&host, key, json!({"FIRST":"a","SECOND":"b"})),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        run(&host, "secrets", "request", request(&chat)),
        Err(ActionError::Unavailable)
    );
    assert!(!dir.join("config").exists());
}

#[tokio::test]
async fn preflight_blocks_invalid_or_ambiguous_requests_and_preserves_concurrent_edits() {
    let (host, dir, chat) = setup();
    for (field, invalid) in [
        ("names", json!([])),
        ("names", json!(["KEY", "KEY"])),
        ("names", json!(["3NUM"])),
        ("names", json!(["NAME=sample"])),
        ("names", json!(["x".repeat(129)])),
        ("writeEnv", json!("../.env")),
        ("writeEnv", json!(".git/.env")),
        ("writeEnv", json!("startup.sh")),
        ("writeEnv", json!("some/.env\n.local")),
        ("writeEnv", json!(dir.parent().unwrap().join(".env"))),
        ("values", json!({})),
        ("describe", json!({"UNREQUESTED":"x"})),
    ] {
        let mut input = request(&chat);
        input[field] = invalid;
        assert_eq!(
            run(&host, "secrets", "request", input),
            Err(ActionError::InvalidPayload)
        );
    }
    let mut stale = request(&chat);
    stale["turnId"] = json!("nonexistent");
    assert_eq!(
        run(&host, "secrets", "request", stale),
        Err(ActionError::Unavailable)
    );
    let path = dir.join("config/.env.local");
    fs::create_dir(dir.join("config")).unwrap();
    fs::write(&path, "FIRST=old\nFIRST=old\n").unwrap();
    assert_eq!(
        run(&host, "secrets", "request", request(&chat)).unwrap(),
        json!({"status":"ambiguous"})
    );
    fs::write(&path, "FIRST=old\n").unwrap();
    let key = ticket(&host, &chat);
    let values = json!({"FIRST":"new","SECOND":"added"});
    fs::write(&path, "FIRST=old\nOTHER=retain\n").unwrap();
    let result = submit(&host, key, values.clone()).unwrap();
    assert_eq!(result["result"]["updated"], 1);
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "FIRST='new'\nOTHER=retain\nSECOND='added'\n"
    );
    let key = ticket(&host, &chat);
    let edit = "FIRST=manual\nSECOND='added'\n";
    fs::write(&path, edit).unwrap();
    assert_eq!(submit(&host, key, values).unwrap()["status"], "conflict");
    assert_eq!(fs::read_to_string(path).unwrap(), edit);
}

#[cfg(unix)]
#[tokio::test]
async fn symlinks_and_hardlinks_are_rejected_even_when_added_after_preflight() {
    use std::os::unix::fs::symlink;
    let (host, dir, chat) = setup();
    let external = workspace();
    let link = dir.join("config");
    let key = ticket(&host, &chat);
    symlink(&external, &link).unwrap();
    assert_eq!(
        submit(&host, key, json!({"FIRST":"one","SECOND":"two"})).unwrap()["status"],
        "failed"
    );
    assert!(!external.join(".env.local").exists());
    fs::write(external.join(".env"), "unchanged").unwrap();
    symlink(external.join(".env"), dir.join("link.env")).unwrap();
    fs::hard_link(external.join(".env"), dir.join("hard.env")).unwrap();
    for filename in ["config/.env.local", "link.env", "hard.env"] {
        let mut input = request(&chat);
        input["writeEnv"] = json!(filename);
        assert_eq!(
            run(&host, "secrets", "request", input),
            Err(ActionError::InvalidPayload)
        );
    }
    assert_eq!(
        fs::read_to_string(external.join(".env")).unwrap(),
        "unchanged"
    );
}
