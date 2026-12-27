use super::*;
use crate::Plugins;
use inf_codes_sync::Action;

fn call(host: &Host, plugin: &str, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

fn setup(store: Arc<Store>) -> Host {
    let mut host = Host::default();
    projects::install(&mut host, store.clone()).unwrap();
    chats::install(&mut host, store.clone()).unwrap();
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    install(&mut host, store.clone(), &workspace).unwrap();
    Plugins::new(store, "mac").register(&mut host).unwrap();
    host
}

#[test]
fn previews_use_the_chats_own_folder_and_never_publish_file_data() {
    let host = setup(Arc::new(Store::memory().unwrap()));
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../apps/app-frontend");
    let project = call(&host, "projects", "create", json!({"path":folder})).unwrap();
    let chat = call(
        &host,
        "chats",
        "create",
        json!({"title":"Design", "projectId":project["id"]}),
    )
    .unwrap();
    let other = call(&host, "chats", "create", json!({"title":"No project"})).unwrap();
    let before = host.snapshot();
    let load =
        |id: &Value, file: &str| call(&host, "inline-vis", "preview", json!({"id":id,"file":file}));
    let html = load(&chat["id"], "index.html").unwrap();
    let bytes = std::fs::read(folder.join("index.html")).unwrap();
    assert_eq!(html["size"], bytes.len());
    assert_eq!(html["sha256"], hex::encode(Sha256::digest(&bytes)));
    assert_eq!(html["data"], STANDARD.encode(&bytes));
    assert_eq!(
        load(&other["id"], "index.html"),
        Err(ActionError::Unavailable)
    );
    assert!(load(&other["id"], "README.md").is_ok());
    assert_eq!(
        load(&chat["id"], "README.md"),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        load(&json!("missing"), "index.html"),
        Err(ActionError::Unavailable)
    );
    let image = call(
        &host,
        "inline-vis",
        "preview",
        json!({
            "id":chat["id"], "file":"index.html", "source":"workspace", "asset":"public/favicon.svg"
        }),
    )
    .unwrap();
    assert_eq!(
        image["data"],
        STANDARD.encode(std::fs::read(folder.join("public/favicon.svg")).unwrap())
    );
    assert_eq!(
        call(
            &host,
            "inline-vis",
            "preview",
            json!({"id":chat["id"], "file":"missing.html", "asset":"public/favicon.svg"})
        ),
        Err(ActionError::Unavailable)
    );
    assert_eq!(before, host.snapshot());
    call(&host, "projects", "delete", json!({"id": project["id"]})).unwrap();
    assert_eq!(load(&chat["id"], "index.html").unwrap(), html);
}

#[test]
fn rejects_traversal_bad_sources_unsupported_documents_and_unbound_storage() {
    let host = setup(Arc::new(Store::memory().unwrap()));
    let chat = call(&host, "chats", "create", json!({"title":"Files"})).unwrap();
    let id = &chat["id"];
    let load = |payload| call(&host, "inline-vis", "preview", payload);
    for file in [
        "",
        "/",
        "/tmp/a.htm",
        "~/demo.md",
        "C:/a.html",
        "C:\\a.md",
        "folder/../index.html",
        "x//file.md",
        ".git/config.md",
        "../report.md",
        "test.html\0.md",
        "report.txt",
        "https://example.org/a.md",
        "page.html?file=x",
        "a.md:secret.md",
    ] {
        assert_eq!(
            load(json!({"id":id,"file":file})),
            Err(ActionError::InvalidPayload),
            "{file}"
        );
    }
    for payload in [
        json!({"id":id,"file":"README.md","source":"external"}),
        json!({"id":id,"file":"README.md","path":"."}),
        json!({"id":id,"file":"README.md","offset":1}),
        json!({"id":id,"file":"README.md","offset":CHUNK}),
        json!({"id":id,"file":"README.md","asset":"../favicon.svg"}),
        json!({"id":id,"file":"README.md","asset":""}),
        json!({"id":id,"file":"README.md","asset":".env"}),
        json!([id, "workspace", "README.md"]),
    ] {
        assert_eq!(load(payload), Err(ActionError::InvalidPayload));
    }
    assert_eq!(
        load(json!({"id":id,"file":"README.md","source":"thread-storage"})),
        Err(ActionError::Unavailable)
    );
}

#[test]
fn reads_are_bounded_even_if_the_file_grows_and_binary_content_is_only_an_asset() {
    let data = [0xff, 0];
    assert_eq!(read(&data[..], data.len(), false).unwrap(), data);
    for data in [&data[..], b"a\0b", &[0xff]] {
        assert_eq!(
            read(data, data.len(), true),
            Err(ActionError::InvalidPayload)
        );
    }
    let growing = std::io::repeat(b'x').take(MAX_DOCUMENT as u64 + 1);
    assert_eq!(read(growing, 1, true), Err(ActionError::InvalidPayload));
    assert_eq!(read(&b""[..], 0, true).unwrap(), Vec::<u8>::new());
}

#[test]
fn disabling_blocks_even_direct_calls_survives_reopen_and_never_removes_the_builtin() {
    let store = Arc::new(Store::memory().unwrap());
    let host = setup(store.clone());
    let chat = call(&host, "chats", "create", json!({"title":"Report"})).unwrap();
    let request = json!({"id":chat["id"],"file":"README.md"});
    let change = |host: &Host, method| call(host, "plugins", method, json!({"id":"inline-vis"}));
    let id = chat["id"].as_str().unwrap();
    let (guide, directory) = instructions(&host, &store, id);
    assert!(guide.as_ref().unwrap().contains("`inline-vis`"));
    assert!(!guide.unwrap().contains("INF_CODES_THREAD_STORAGE"));
    assert!(directory.is_none());
    assert!(call(&host, "inline-vis", "preview", request.clone()).is_ok());
    change(&host, "disable").unwrap();
    let reopened = setup(store.clone());
    assert_eq!(instructions(&reopened, &store, id), (None, None));
    assert_eq!(
        call(&reopened, "inline-vis", "preview", Value::Null),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(&reopened, "inline-vis", "preview", request.clone()),
        Err(ActionError::Unavailable)
    );
    assert_eq!(change(&reopened, "uninstall"), Err(ActionError::Protected));
    change(&reopened, "enable").unwrap();
    assert!(instructions(&reopened, &store, id).0.is_some());
    assert!(call(&reopened, "inline-vis", "preview", request).is_ok());
}
