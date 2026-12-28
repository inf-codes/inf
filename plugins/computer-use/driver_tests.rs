use super::*;

// This process models one app with a button and a private field. It checks
// the actual stdio requests without opening any window or contacting an OS API.
#[cfg(unix)]
fn fixture(mode: &str) -> Driver {
    let source = r#"#!/bin/sh
[ "$#" = 4 ] && [ "$1" = mcp ] && [ "$2" = --embedded ] && [ "$3" = --direct ] && [ "$4" = --legacy-mcp ] || exit 10
[ "$DO_NOT_TRACK" = 1 ] && [ "$CUA_DRIVER_RS_TELEMETRY_ENABLED" = false ] || exit 11
[ "$CUA_DRIVER_PERMISSION_MODE" = standard ] && [ "$CUA_DRIVER_RS_UPDATE_CHECK" = false ] || exit 12
[ "${CUA_DRIVER_RS_HOME%/runtime}" -ef .. ] || exit 13
[ -d "$HOME" ] && [ "$HOME" = "$CUA_DRIVER_RS_HOME" ] && [ "$USERPROFILE" = "$HOME" ] && [ "$LOCALAPPDATA" = "$HOME" ] || exit 14
mode='%MODE%'
seq=0
while IFS= read -r request; do
  case "$request" in
    *notifications/initialized*) continue ;;
  esac
  seq=$((seq+1))
  case "$request" in
    *'"method":"initialize"'*)
      result='{"protocolVersion":"2025-06-18","serverInfo":{"name":"cua-driver","version":"%VERSION%"}}' ;;
    *'"method":"tools/list"'*)
      result='{"tools":[{"name":"check_permissions","inputSchema":{"type":"object"}},{"name":"list_windows","inputSchema":{"type":"object"}},{"name":"get_window_state","inputSchema":{"type":"object"}},{"name":"click","inputSchema":{"type":"object"}},{"name":"press_key","inputSchema":{"type":"object"}},{"name":"scroll","inputSchema":{"type":"object"}},{"name":"type_text","inputSchema":{"type":"object"}},{"name":"shell","inputSchema":{"type":"object"}}]}' ;;
    *'"name":"check_permissions"'*)
      case "$request" in *'"prompt":true'*|*'"probe_direct_capture":true'*) exit 1 ;; esac
      result='{"structuredContent":{"accessibility":true,"screen_recording":true,"x11":true,"atspi":true,"uia":true,"source":{"session_id":1},"dbus_session_bus_address":"hidden"}}'
      if [ "$seq" -gt 3 ] && [ "$mode" = protected ]; then result='{"structuredContent":{"secure_event_input_enabled":true}}'; fi
      if [ "$seq" -gt 3 ] && [ "$mode" = revoked ]; then result='{"structuredContent":{"accessibility":false,"screen_recording":false,"atspi":false}}'; fi ;;
    *'"name":"list_windows"'*)
      case "$request" in *'"on_screen_only":true'*) ;; *) exit 2 ;; esac
      result='{"structuredContent":{"windows":[{"pid":41,"window_id":33,"title":"Test","app_name":"Calculator","is_on_screen":true,"bounds":{"width":128,"height":128}},{"pid":44,"window_id":99,"title":"Private","app_name":"Google Chrome","is_on_screen":true}]}}'
      if [ "$seq" -gt 4 ] && [ "$mode" = replaced ]; then result='{"structuredContent":{"windows":[]}}'; fi
      if [ "$seq" -gt 4 ] && [ "$mode" = renamed ]; then result='{"structuredContent":{"windows":[{"pid":41,"window_id":33,"title":"Other document","app_name":"Calculator","is_on_screen":true,"bounds":{"width":128,"height":128}}]}}'; fi ;;
    *'"name":"get_window_state"'*)
      case "$request" in
        *'"include_accessibility_tree":true'*'"include_screenshot":false'*'"pid":41'*'"window_id":33'*)
          result='{"structuredContent":{"pid":41,"window_id":33,"elements":[{"role":"AXButton","label":"Seven","value":"hidden","element_token":"s00000001:4"},{"role":"AXTextField","label":"Search","element_token":"s00000001:5"},{"role":"textfield","label":"Private","is_password":true},{"role":"button","label":"Web","in_web_content":true}]}}' ;;
        *'"include_accessibility_tree":false'*'"include_screenshot":true'*'"pid":41'*'"window_id":33'*)
          result='{"structuredContent":{"pid":41,"window_id":33},"content":[{"type":"image","mimeType":"image/png","data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}]}' ;;
        *) exit 3 ;;
      esac ;;
    *'"name":"click"'*|*'"name":"type_text"'*|*'"name":"press_key"'*|*'"name":"scroll"'*)
      case "$request" in *'"target":{"kind":"window","pid":41,"window_id":33}'*) ;; *) exit 4 ;; esac
      case "$request" in
        *'"element_token":"s00000001:4"'*|*'"element_token":"s00000001:5"'*'"text":"hello"'*|*'"key":"tab"'*|*'"direction":"down"'*) ;;
        *) exit 5 ;;
      esac
      result='{"structuredContent":{"ok":true}}'
      if [ "$mode" = stale ]; then result='{"structuredContent":{"status":"refused","refusal":{"code":"stale_element_token"}}}'; fi ;;
    *) exit 6 ;;
  esac
  printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$seq" "$result"
done
"#;
    let version = if mode == "changed" {
        "0.0.0"
    } else {
        installer::version()
    };
    let script = source.replace("%VERSION%", version).replace("%MODE%", mode);
    let (root, path) = installer::tests::install_fixture(script.as_bytes());
    Driver::spawn(&root, &path).unwrap()
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_to_another_driver_home_is_never_followed() {
    let (root, path) = installer::tests::install_fixture(b"#!/bin/sh\nexit 1\n");
    let other = root.parent().unwrap().join("foreign");
    installer::create_directory(&other).unwrap();
    std::os::unix::fs::symlink(&other, root.join("runtime")).unwrap();
    assert!(matches!(Driver::spawn(&root, &path), Err(Problem::Storage)));
    assert_eq!(std::fs::read_dir(other).unwrap().count(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn the_controlled_mcp_process_receives_only_reviewed_targeted_actions() {
    bounded(exercise_controls()).await.unwrap();
}

#[cfg(unix)]
async fn exercise_controls() -> Result<(), Problem> {
    let mut driver = fixture("ok");
    let live = || true;
    let health = driver.handshake(&live).await?;
    assert!(health.ready());
    assert_eq!(health.tools, tools::WINDOW);
    assert!(!json!(health).to_string().contains("hidden"));
    let windows = driver.windows(&live).await?;
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].label(), "Calculator · Test (#33)");
    let window = &windows[0];
    let mut same_name = window.clone();
    same_name.title.clone_from(&window.app);
    assert_eq!(same_name.label(), "Calculator (#33)");
    let read = Invocation::parse(Tool::Read, &json!({}), &[]).unwrap();
    let Output::Elements(rows) = driver.execute(window, &read, &live).await? else {
        panic!("missing controls")
    };
    let public = json!(rows);
    assert_eq!(rows.len(), 2);
    assert!(
        Invocation::parse(
            Tool::Type,
            &json!({"control":public[0]["id"],"text":"hello"}),
            &rows
        )
        .is_none()
    );
    assert_eq!(public[1]["role"], "textbox");
    assert_eq!(public[0]["label"], "Seven");
    assert!(!public.to_string().contains("hidden") && !public.to_string().contains("s00000001:4"));
    for (tool, args) in [
        (Tool::Click, json!({"control":public[0]["id"]})),
        (
            Tool::Type,
            json!({"control":public[1]["id"],"text":"hello"}),
        ),
        (Tool::Key, json!({"key":"tab"})),
        (Tool::Scroll, json!({"direction":"down"})),
    ] {
        let request = Invocation::parse(tool, &args, &rows).unwrap();
        assert!(matches!(
            driver.execute(window, &request, &live).await?,
            Output::Done
        ));
    }
    let image = Invocation::parse(Tool::Screenshot, &json!({}), &[]).unwrap();
    assert!(
        matches!(driver.execute(window,&image,&live).await?,Output::Image(url) if url.starts_with("data:image/png;base64,"))
    );
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn changed_version_window_permissions_or_live_approval_stop_delivery() {
    let mut changed = fixture("changed");
    assert!(matches!(
        changed.handshake(&|| true).await,
        Err(Problem::Protocol)
    ));
    for (mode, expected) in [
        ("revoked", Problem::Permission),
        ("protected", Problem::SecureInput),
        ("replaced", Problem::Window),
        ("renamed", Problem::Window),
        ("stopped", Problem::Cancelled),
    ] {
        let mut driver = fixture(mode);
        driver.handshake(&|| true).await.unwrap();
        let windows = driver.windows(&|| true).await.unwrap();
        let request = Invocation::parse(Tool::Key, &json!({"key":"tab"}), &[]).unwrap();
        let live = || mode != "stopped";
        let result = driver.execute(&windows[0], &request, &live).await;
        assert_eq!(result.err(), Some(expected));
    }
    let mut driver = fixture("stale");
    let live = || true;
    driver.handshake(&live).await.unwrap();
    let windows = driver.windows(&live).await.unwrap();
    let read = Invocation::parse(Tool::Read, &json!({}), &[]).unwrap();
    let Output::Elements(rows) = driver.execute(&windows[0], &read, &live).await.unwrap() else {
        panic!("missing controls")
    };
    let args = json!({"control":json!(rows)[1]["id"],"text":"hello"});
    let entry = Invocation::parse(Tool::Type, &args, &rows).unwrap();
    let result = driver.execute(&windows[0], &entry, &live).await;
    assert_eq!(result.err(), Some(Problem::Window));
}

#[test]
fn no_generic_dispatch_coordinates_shortcuts_hidden_fields_or_foreign_targets() {
    for (tool, args) in [
        (Tool::Read, json!({"pid":1})),
        (Tool::Click, json!({"x":1,"y":2})),
        (Tool::Click, json!({"control":"stale"})),
        (Tool::Type, json!({"text":"a\nb"})),
        (Tool::Type, json!({"text":"x".repeat(501)})),
        (Tool::Type, json!({"text":"x\u{202e}"})),
        (Tool::Key, json!({"key":"meta+r"})),
        (Tool::Key, json!({"key":"tab","modifiers":["cmd"]})),
        (Tool::Screenshot, json!({"file":"path"})),
        (Tool::Scroll, json!({"direction":"sideways"})),
        (Tool::TabFill, json!({"text":"test","selector":"body"})),
    ] {
        assert!(Invocation::parse(tool, &args, &[]).is_none());
    }
    assert!(element(&json!({"role":"button","label":"Hidden","is_password":true})).is_none());
    assert!(element(&json!({"role":"edit","label":"Unverified"})).is_none());
    assert!(
        element(&json!({"role":"AXTextField","label":"Private","subrole":"AXSecureTextField"}))
            .is_none()
    );
    let search =
        element(&json!({"role":"AXTextField","subrole":"AXSearchField","placeholder":"Search"}))
            .unwrap();
    assert_eq!(json!(search)["label"], "Search");
    assert!(element(&json!({"role":"entry","label":"Private","value":"Private"})).is_none());
    for token in ["", "4", "s00000001:", "s00000001:-1", "s00000001:4:5"] {
        let row =
            element(&json!({"role":"button","label":"Example","element_token":token})).unwrap();
        let args = json!({"control":json!(row)["id"]});
        assert!(Invocation::parse(Tool::Click, &args, &[row]).is_none());
    }
    for (role, expected) in [
        ("Edit", "textbox"),
        ("entry", "textbox"),
        ("push button", "button"),
        ("AXButton", "button"),
    ] {
        let control = element(&json!({
            "role": role, "label": "Search", "is_password": false, "element_token": "s00000001:5"
        }))
        .unwrap();
        assert_eq!(json!(control)["role"], expected);
        if expected == "textbox" {
            let id = json!(control)["id"].clone();
            for text in ["a\nb".to_owned(), "x".repeat(501), "x\u{202e}".into()] {
                assert!(
                    Invocation::parse(
                        Tool::Type,
                        &json!({"control":id,"text":text}),
                        std::slice::from_ref(&control)
                    )
                    .is_none()
                );
            }
        }
    }
    assert!(!tools::valid(&[Tool::Type], &tools::WINDOW));
    for name in [
        "Inf",
        "System Settings",
        "Chrome",
        "Firefox",
        "Terminal",
        "1Password",
        "SecurityAgent",
    ] {
        assert!(
            Window::parse(
                &json!({"app_name":name,"title":"Test","pid":21,"window_id":41,"is_on_screen":true})
            )
            .is_none()
        );
    }
    let image = json!({"content":[{"type":"image","mimeType":"image/png","data":STANDARD.encode("regular text")}]});
    assert!(matches!(screenshot(&image), Err(Problem::Window)));
    assert_eq!(
        Tool::Read.definition(true).native_capability,
        "supportsNativeComputerUse"
    );
    assert_eq!(Tool::Read.definition(false).native_capability, "");
}

#[cfg(unix)]
#[tokio::test]
async fn advertised_native_control_wins_unless_the_owner_chooses_the_driver() {
    use inf_codes_providers::{Config, Engine, Event, Kind, ProviderConfig, Turn};

    let adapter = r#"
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"supportsNativeComputerUse":true}}}'
read -r open || exit 2
echo '{"id":2,"result":{"providerThreadId":"native"}}'
read -r _ || exit 3
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"active"}]}}'
echo '{"id":11,"method":"item/tool/call","params":{"threadId":"local","providerThreadId":"native","turnId":"active","callId":"once","tool":"inf_window_screenshot","arguments":{}}}'
read -r response || exit 4
case "$open" in
    *'"name":"inf_window_screenshot"'*)
        case "$response" in *'data:image/png;base64,fixture'*'"type":"inputImage"'*'"success":true'*) ;; *) exit 5 ;; esac ;;
    *) case "$response" in *'"success":false'*) ;; *) exit 6 ;; esac ;;
esac
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"done"},{"kind":"turn.boundary","status":"completed"}]}}'
"#;
    let engine = Engine::with_bridge(Config {
        builtins: false,
        providers: vec![ProviderConfig {
            id: "test".into(),
            name: "Local test provider".into(),
            kind: Kind::Pi,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), adapter.into()],
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    for auto in [true, false] {
        let mut run = engine
            .start(Turn {
                provider: "test".into(),
                prompt: "test".into(),
                thread_id: Some("local".into()),
                dynamic_tools: vec![Tool::Screenshot.definition(auto)],
                ..Default::default()
            })
            .unwrap();
        let mut called = false;
        loop {
            let event = timeout(Duration::from_secs(5), run.events.recv())
                .await
                .unwrap()
                .unwrap();
            match event {
                Event::Session { .. } => {
                    assert_eq!(run.control.offered_tool(Tool::Screenshot.name()), !auto)
                }
                Event::ToolCall { id, name, .. } => {
                    assert!(!auto && !called);
                    assert_eq!(name, Tool::Screenshot.name());
                    assert!(run.control.tool_live(&id));
                    assert!(
                        run.control
                            .tool_image(&id, "data:image/png;base64,fixture".into())
                    );
                    assert!(!run.control.tool_live(&id));
                    called = true;
                }
                Event::Done => break,
                Event::Failed { message } => panic!("{message}"),
                _ => {}
            }
        }
        assert_eq!(called, !auto);
    }
}
