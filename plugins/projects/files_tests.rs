use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use inf_codes_providers::MAX_ATTACHMENT_BYTES;
use std::{fs, io::Write};

fn project() -> (Host, PathBuf, Value) {
    let dir = tempfile::Builder::new()
        .prefix("inf-codes-project-")
        .tempdir()
        .unwrap()
        .keep()
        .canonicalize()
        .unwrap();
    let host = open(&Arc::new(Store::memory().unwrap()));
    let row = call(&host, "projects", "create", json!({"path":dir})).unwrap();
    (host, dir, row["id"].clone())
}

#[test]
fn search_ranks_duplicate_names_and_returns_only_relative_paths_to_the_owner() {
    let (host, dir, id) = project();
    for path in ["src", "tests"] {
        fs::create_dir(dir.join(path)).unwrap();
        fs::write(dir.join(path).join("Main.ts"), "private contents").unwrap();
    }
    fs::write(dir.join("domain.ts"), "unrelated").unwrap();
    let before = host.snapshot();
    let request = json!({"projectId":id, "query":"main.ts"});
    assert_eq!(
        call(&host, "projects", "search", request.clone()).unwrap(),
        json!({"paths":["src/Main.ts", "tests/Main.ts", "domain.ts"], "truncated":false})
    );
    let search = |query: &str| {
        call(
            &host,
            "projects",
            "search",
            json!({"projectId":id,"query":query}),
        )
        .unwrap()
    };
    assert_eq!(search("TESTS/ma")["paths"], json!(["tests/Main.ts"]));
    assert_eq!(search("none")["paths"], json!([]));
    let other = open(&Arc::new(Store::memory().unwrap()));
    assert_eq!(
        call(&other, "projects", "search", request),
        Err(ActionError::Unavailable)
    );
    for n in 0..55 {
        fs::write(dir.join(format!("item-{n}.md")), "").unwrap();
    }
    let page = search("");
    assert_eq!(page["truncated"], true);
    assert_eq!(page["paths"].as_array().unwrap().len(), 50);
    assert_eq!(host.snapshot(), before);
}

#[test]
fn selected_bytes_are_chunked_and_versioned_and_keep_the_existing_chat_binding() {
    let (host, dir, id) = project();
    let chat = call(
        &host,
        "chats",
        "create",
        json!({"projectId":id,"title":"Bound"}),
    )
    .unwrap();
    let other = call(&host, "chats", "create", json!({"title":"Unbound"})).unwrap();
    let chunk = crate::chats::attachments::CHUNK;
    let path = "Notes 1.md";
    let data = vec![b'x'; chunk + 3];
    fs::write(dir.join(path), &data).unwrap();
    let request = json!({"projectId":id,"path":path,"offset":0});
    let first = call(&host, "projects", "file", request.clone()).unwrap();
    assert_eq!(first["size"], data.len());
    assert_eq!(first["data"], STANDARD.encode(&data[..chunk]));
    call(&host, "projects", "delete", json!({"id":id})).unwrap();
    let before = host.snapshot();
    assert_eq!(
        call(&host, "projects", "file", request),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(
            &host,
            "projects",
            "search",
            json!({"chatId":chat["id"],"query":"Notes"})
        )
        .unwrap()["paths"],
        json!([path])
    );
    let read = |id: &Value, offset: usize| {
        call(
            &host,
            "projects",
            "file",
            json!({"chatId":id,"path":path,"offset":offset}),
        )
    };
    assert_eq!(read(&other["id"], 0), Err(ActionError::Unavailable));
    let last = read(&chat["id"], chunk).unwrap();
    assert_eq!(last["version"], first["version"]);
    assert_eq!(last["data"], STANDARD.encode(&data[chunk..]));
    assert_eq!(read(&chat["id"], 1), Err(ActionError::InvalidPayload));
    assert_eq!(
        read(&chat["id"], chunk * 2),
        Err(ActionError::InvalidPayload)
    );
    fs::OpenOptions::new()
        .append(true)
        .open(dir.join(path))
        .unwrap()
        .write_all(b"changed")
        .unwrap();
    assert_ne!(
        read(&chat["id"], chunk).unwrap()["version"],
        first["version"]
    );
    assert_eq!(host.snapshot(), before);
}

#[test]
fn forged_requests_cannot_bypass_exclusions_or_attachment_limits() {
    let (host, dir, id) = project();
    for payload in [
        json!({"query":"x"}),
        json!({"projectId":id,"chatId":"chat","query":"x"}),
        json!({"projectId":id,"query":"","root":dir}),
        json!({"projectId":id,"query":"a".repeat(1025)}),
    ] {
        assert_eq!(
            call(&host, "projects", "search", payload),
            Err(ActionError::InvalidPayload)
        );
    }
    let read = |path: &str| {
        call(
            &host,
            "projects",
            "file",
            json!({"projectId":id, "path":path, "offset":0}),
        )
    };
    for path in [
        ".env.local",
        "prod.env",
        "id_ed25519",
        "auth.pem",
        "auth.json",
        "Credentials.json",
        "report.pdf",
    ] {
        fs::write(dir.join(path), "sensitive").unwrap();
        assert_eq!(read(path), Err(ActionError::InvalidPayload));
    }
    fs::File::create(dir.join("oversize"))
        .unwrap()
        .set_len(MAX_ATTACHMENT_BYTES as u64 + 1)
        .unwrap();
    for path in [
        "",
        "oversize",
        "../file",
        "src/../file",
        "src//file",
        "/etc/passwd",
        "C:\\file",
        "x:stream",
        ".git/config",
        "node_modules/x",
        "a\u{202e}txt",
        "foo/.env",
    ] {
        assert_eq!(read(path), Err(ActionError::InvalidPayload), "{path}");
    }
    assert_eq!(
        call(
            &host,
            "projects",
            "search",
            json!({"projectId":id,"query":""})
        )
        .unwrap()["paths"],
        json!([])
    );
    for (name, data) in [
        ("binary", b"\0".as_slice()),
        ("bad.png", b"invalid"),
        ("bad.txt", b"\xff"),
        ("hidden.txt", b"comment\n-----BEGIN PRIVATE KEY-----\n"),
    ] {
        fs::write(dir.join(name), data).unwrap();
        assert_eq!(read(name), Err(ActionError::InvalidPayload));
    }
}

#[cfg(unix)]
#[test]
fn directory_and_file_links_are_neither_listed_nor_readable() {
    use std::os::unix::fs::symlink;
    let (host, dir, id) = project();
    let (_, outside, _) = project();
    fs::write(outside.join("private"), "outside").unwrap();
    symlink(&outside, dir.join("alias")).unwrap();
    symlink(outside.join("private"), dir.join("linked")).unwrap();
    fs::hard_link(outside.join("private"), dir.join("shared")).unwrap();
    assert_eq!(
        call(
            &host,
            "projects",
            "search",
            json!({"projectId":id,"query":""})
        )
        .unwrap()["paths"],
        json!([])
    );
    for path in ["alias/private", "linked", "shared"] {
        assert_eq!(
            call(
                &host,
                "projects",
                "file",
                json!({"projectId":id,"path":path,"offset":0})
            ),
            Err(ActionError::Unavailable)
        );
    }
}
