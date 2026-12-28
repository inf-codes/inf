#[path = "phone.rs"]
mod phone;

use super::*;
use crate::Server;
use axum::{
    Router,
    body::{Body, Bytes},
    extract::Request,
    http::{Response, StatusCode, header},
};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use futures_util::{SinkExt, StreamExt};
use inf_codes_relay::Relay;
use inf_codes_sync::{Action, Config, Endpoint};
use reqwest::{Client, redirect::Policy};
use std::{
    convert::Infallible,
    net::{Ipv4Addr, SocketAddr},
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::timeout,
};
use tokio_tungstenite::{
    accept_async, client_async,
    tungstenite::{Message, client::IntoClientRequest},
};

fn action(method: &str, payload: Value) -> Action {
    Action {
        plugin: "browser".into(),
        action: method.into(),
        payload,
    }
}

#[tokio::test]
async fn only_the_local_owner_can_approve_a_connected_phone_and_a_loopback_site() {
    let server = Server::in_memory(Config::local()).unwrap();
    let local = server.network.subscribe().borrow().local.clone().unwrap();
    for url in [
        "https://localhost:3000/path#ok",
        "http://127.0.0.1:8080",
        "http://[::1]/",
    ] {
        assert!(local_url(url).is_some());
        assert_eq!(
            server
                .network
                .dispatch(
                    &local,
                    action("share", json!({"phone":"missing","url":url}))
                )
                .await,
            Err(ActionError::Offline)
        );
    }
    for url in [
        "file:///tmp/test",
        "http://localhost.example",
        "https://localhost@evil.test/",
        "http://name:secret@localhost/",
        "http://192.168.1.1",
        "http://[::]",
        "https://localhost:0",
        "javascript:void(0)",
        "http://localhost//outside.test",
        "http://localhost/\\host",
        "http://localhost/\n",
    ] {
        assert_eq!(
            server
                .network
                .dispatch(&local, action("share", json!({"phone":"phone","url":url})))
                .await,
            Err(ActionError::InvalidPayload)
        );
    }
    for method in [
        "open",
        "input",
        "close",
        "frame",
        "share",
        "revoke",
        "preview",
        "openLocalSite",
    ] {
        assert_eq!(
            server.host.dispatch(action(method, Value::Null)),
            Err(ActionError::Unavailable)
        );
    }
    assert!(matches!(
        server
            .network
            .open_tunnel(&local, "browser", "unused")
            .await,
        Err(ActionError::Forbidden)
    ));
}

struct Pair {
    server: Server,
    primary: Arc<Network>,
    sibling: Arc<Network>,
    tasks: JoinSet<()>,
}

impl Pair {
    async fn new() -> Self {
        let mut tasks = JoinSet::new();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
        let router = Relay::new(
            &json!([
                {"left":"1".repeat(64),"right":"2".repeat(64)},
                {"left":"3".repeat(64),"right":"4".repeat(64)}
            ])
            .to_string(),
        )
        .unwrap();
        tasks.spawn(async move { router.serve(listener).await.unwrap() });
        let config = |id: &str, kind: &str, peers: Value| {
            json!({
                "id":id,"kind":kind,"group":"a".repeat(32),"relay":relay,"peers":peers
            })
        };
        let server = Server::in_memory(
            serde_json::from_value(config(
                "mac",
                "server",
                json!([
                    {"id":"phone","kind":"phone","token":"1".repeat(64),"key":"b".repeat(64)},
                    {"id":"other","kind":"phone","token":"3".repeat(64),"key":"c".repeat(64)}
                ]),
            ))
            .unwrap(),
        )
        .unwrap();
        let phone = |id, token: &str, key: &str| {
            let peers =
                json!([{"id":"mac","kind":"server","token":token.repeat(64),"key":key.repeat(64)}]);
            let link = BASE64_URL_SAFE_NO_PAD.encode(config(id, "phone", peers).to_string());
            Arc::new(
                Network::mobile(&Url::parse(&format!("inf.codes://pair#{link}")).unwrap()).unwrap(),
            )
        };
        let primary = phone("phone", "2", "b");
        let sibling = phone("other", "4", "c");
        tasks.spawn(server.network.clone().run());
        tasks.spawn(primary.clone().run());
        tasks.spawn(sibling.clone().run());
        drop(
            server
                .network
                .subscribe()
                .wait_for(|view| view.connected_devices().count() == 2)
                .await
                .unwrap(),
        );
        Self {
            server,
            primary,
            sibling,
            tasks,
        }
    }

    async fn share(&self, url: &str, replace: Option<&str>) -> String {
        let reply = self
            .server
            .network
            .dispatch(
                "mac",
                action(
                    "share",
                    json!({"phone":"phone","url":url,"replace":replace}),
                ),
            )
            .await
            .unwrap();
        let id = reply["id"].as_str().unwrap();
        let revision = self.server.host.snapshot().revision;
        for (peer, selected) in [(&self.primary, true), (&self.sibling, false)] {
            let mut view = peer.subscribe();
            let state = view
                .wait_for(|v| {
                    v.nodes["mac"]
                        .snapshot
                        .as_ref()
                        .is_some_and(|s| s.revision >= revision)
                })
                .await
                .unwrap();
            let current = &state.nodes["mac"].snapshot.as_ref().unwrap().plugins["browser"];
            assert_eq!(current["proxyVersion"], 1);
            if selected {
                assert_eq!(current["share"], json!({"id":id, "url":url}));
            } else {
                assert!(current["share"].is_null());
            }
        }
        id.to_owned()
    }

    async fn revoke(&self, id: &str) {
        self.server
            .network
            .dispatch("mac", action("revoke", json!(id)))
            .await
            .unwrap();
    }

    async fn site(&mut self, requests: Arc<AtomicUsize>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let base = origin.clone();
        let app = Router::new().fallback(move |req: Request| {
            requests.fetch_add(1, Ordering::SeqCst);
            let base = base.clone();
            async move {
                let response = Response::builder();
                match req.uri().path() {
                    "/redirect" => response
                        .status(307)
                        .header("location", format!("{base}/next?q=1#part"))
                        .body(Body::empty())
                        .unwrap(),
                    "/away" => response
                        .status(302)
                        .header("location", "//other.invalid/path")
                        .body(Body::empty())
                        .unwrap(),
                    "/range" => {
                        assert_eq!(req.headers()[header::RANGE], "bytes=4-7");
                        assert_eq!(req.headers()[header::IF_RANGE], "\"revision\"");
                        response
                            .status(206)
                            .header(header::CONTENT_TYPE, "application/octet-stream")
                            .header(header::CONTENT_RANGE, "bytes 4-7/12")
                            .header(header::ETAG, "\"revision\"")
                            .body(Body::from(vec![0, 127, 128, 255]))
                            .unwrap()
                    }
                    "/pending" => {
                        let head = futures_util::stream::once(async {
                            Ok::<_, Infallible>(Bytes::from_static(b"first"))
                        });
                        response
                            .body(Body::from_stream(
                                head.chain(futures_util::stream::pending()),
                            ))
                            .unwrap()
                    }
                    _ => {
                        let (parts, body) = req.into_parts();
                        let bytes = axum::body::to_bytes(body, http::UPLOAD_LIMIT)
                            .await
                            .unwrap();
                        let headers = parts.headers;
                        let echo = json!({
                            "host":headers[header::HOST].to_str().unwrap(),
                            "origin":headers.get(header::ORIGIN).map(|h| h.to_str().unwrap()),
                            "referer":headers.get(header::REFERER).map(|h| h.to_str().unwrap()),
                            "cookie":headers.get(header::COOKIE).map(|h| h.to_str().unwrap()),
                            "secret":headers.contains_key("x-inf-preview"),
                            "forwarded":headers.contains_key("x-forwarded-host"),
                            "method":parts.method.as_str(), "path":parts.uri.to_string(),
                            "bytes":bytes.len()
                        });
                        response
                            .header("set-cookie", "site=1; Domain=localhost; Path=/")
                            .header("set-cookie", "__inf_preview=forged; Path=/")
                            .header("access-control-allow-origin", "*")
                            .body(Body::from(echo.to_string()))
                            .unwrap()
                    }
                }
            }
        });
        self.tasks
            .spawn(async move { axum::serve(listener, app).await.unwrap() });
        origin
    }
}

struct Browser {
    _preview: phone::Preview,
    client: Client,
    addr: SocketAddr,
    origin: String,
    cookie: String,
}

impl Browser {
    async fn open(pair: &Pair, id: &str) -> Self {
        let preview = phone::open(&pair.primary, "mac", id).await.unwrap();
        Self::start(preview, "/app?q=1#here").await
    }

    async fn start(preview: phone::Preview, path: &str) -> Self {
        // The simulated WebView can build its client before the owner has
        // received the tunnel request. Do not rely on another test's TLS setup.
        #[expect(deprecated, reason = "Use the same rustls provider as the relay")]
        let _ = rustls::crypto::ring::default_provider().install_default();
        assert!(preview.url.ends_with(path));
        let entry = Url::parse(&preview.uri).unwrap();
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, entry.port().unwrap()));
        let origin = entry.origin().ascii_serialization();
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .resolve(entry.host_str().unwrap(), addr)
            .build()
            .unwrap();
        let launch = |key: &str| client.get(&preview.uri).header("x-inf-preview", key).send();
        assert_eq!(
            launch("wrong").await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let start = launch(&preview.key).await.unwrap();
        assert_eq!(start.status(), StatusCode::SEE_OTHER);
        assert_eq!(start.headers()[header::LOCATION], path);
        assert_eq!(
            launch(&preview.key).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let header = start.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(header.contains("HttpOnly; SameSite=Strict"));
        let cookie = header.split(';').next().unwrap().to_string();
        Self {
            _preview: preview,
            client,
            addr,
            origin,
            cookie,
        }
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.client
            .get(format!("{}{path}", self.origin))
            .header(header::COOKIE, &self.cookie)
    }
}

async fn offer(phone: &Network) -> Offer {
    let mut views = phone.subscribe();
    let view = views.wait_for(|v| v.nodes["mac"].online).await.unwrap();
    Offer::current(view.nodes["mac"].snapshot.as_ref().unwrap(), "mac").unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_phone_can_open_from_scratch_without_leaking_the_path_or_displacing_another_phone() {
    timeout(Duration::from_secs(8), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let base = pair.site(requests.clone()).await;
        let path = "/orders?x=1#item";
        let url = format!("{base}{path}");
        let stale = offer(&pair.primary).await;
        let open = offer(&pair.primary).await;
        let (preview, id) = phone::open_direct(&pair.primary, "mac", &url, open)
            .await
            .unwrap();
        let desktop = pair.server.host.snapshot();
        let share = &desktop.plugins["browser"]["share"];
        assert_eq!(share["phone"], "phone");
        assert_eq!(share["url"], format!("{base}/"));
        assert_eq!(share["id"], id);
        assert!(phone::open(&pair.primary, "mac", &id).await.is_err());
        assert!(
            phone::open_direct(&pair.primary, "mac", &url, stale)
                .await
                .is_err()
        );
        let mut sibling = pair.sibling.subscribe();
        let view = sibling
            .wait_for(|v| {
                v.nodes["mac"]
                    .snapshot
                    .as_ref()
                    .is_some_and(|s| s.revision >= desktop.revision)
            })
            .await
            .unwrap();
        let other = &view.nodes["mac"].snapshot.as_ref().unwrap().plugins["browser"];
        assert!(other["share"].is_null());
        assert!(!other.to_string().contains(&id));
        assert!(!other.to_string().contains(&base));
        drop(view);
        assert!(matches!(
            phone::open_direct(&pair.sibling, "mac", &url, offer(&pair.sibling).await).await,
            Err(ActionError::Busy)
        ));
        let browser = Browser::start(preview, path).await;
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        let reply = browser.get("/orders?x=1").send().await.unwrap();
        let echo: Value = serde_json::from_slice(&reply.bytes().await.unwrap()).unwrap();
        assert_eq!(echo["path"], "/orders?x=1");
        assert_eq!(echo["secret"], false);
        assert_eq!(
            browser.get("/away").send().await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let mut stream = browser.get("/pending").send().await.unwrap();
        assert_eq!(stream.chunk().await.unwrap().unwrap(), "first");
        let before_revoke = offer(&pair.primary).await;
        pair.revoke(&id).await;
        assert!(!matches!(stream.chunk().await, Ok(Some(_))));
        assert!(
            phone::open_direct(&pair.primary, "mac", &url, before_revoke)
                .await
                .is_err()
        );
        assert_eq!(requests.load(Ordering::SeqCst), 3);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fresh_taps_can_replace_own_shares_and_failed_loads_but_not_revive_stale_offers() {
    timeout(Duration::from_secs(10), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let first = pair.site(requests.clone()).await;
        let second = pair.site(requests.clone()).await;
        let desktop = pair.share(&format!("{first}/old"), None).await;
        let tls = format!("{}/", first.replace("http://", "https://"));
        let (preview, _) =
            phone::open_direct(&pair.primary, "mac", &tls, offer(&pair.primary).await)
                .await
                .unwrap();
        let failed = Browser::start(preview, "/").await;
        assert_eq!(
            failed.get("/").send().await.unwrap().status(),
            StatusCode::BAD_GATEWAY
        );
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        assert!(phone::open(&pair.primary, "mac", &desktop).await.is_err());
        drop(failed);
        for (base, path) in [
            (&first, "/a?b=%26#section"),
            (&first, "/b"),
            (&second, "/c"),
        ] {
            let url = format!("{base}{path}");
            let (preview, _) =
                phone::open_direct(&pair.primary, "mac", &url, offer(&pair.primary).await)
                    .await
                    .unwrap();
            let page = Browser::start(preview, path).await;
            assert_eq!(page.get("/").send().await.unwrap().status(), StatusCode::OK);
        }
        drop(
            pair.server
                .host
                .subscribe()
                .wait_for(|s| s.plugins["browser"]["share"].is_null())
                .await
                .unwrap(),
        );
        assert_eq!(requests.load(Ordering::SeqCst), 3);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn simultaneous_phone_actions_consume_a_single_offer_once() {
    timeout(Duration::from_secs(8), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let url = format!("{}/", pair.site(requests.clone()).await);
        let first = offer(&pair.primary).await;
        let second = offer(&pair.sibling).await;
        assert_eq!(first, second);
        let contenders = tokio::join!(
            phone::open_direct(&pair.primary, "mac", &url, first),
            phone::open_direct(&pair.sibling, "mac", &url, second),
        );
        let (owner, preview, grant) = match contenders {
            (Ok((preview, id)), Err(ActionError::Forbidden)) => ("phone", preview, id),
            (Err(ActionError::Forbidden), Ok((preview, id))) => ("other", preview, id),
            _ => panic!("a single offer should start exactly one session"),
        };
        let published = pair.server.host.snapshot();
        let active = &published.plugins["browser"]["share"];
        assert_eq!(active["phone"], owner);
        assert_eq!(active["id"], grant);
        let browser = Browser::start(preview, "/").await;
        assert_eq!(
            browser.get("/").send().await.unwrap().status(),
            StatusCode::OK
        );
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn owner_rechecks_the_exact_origin_identity_group_and_installation_on_the_tunnel() {
    async fn reject(pair: &Pair, change: impl FnOnce(&mut Open), expected: ActionError) {
        let offer = offer(&pair.primary).await;
        let mut io = pair
            .primary
            .open_tunnel("mac", "browser", &offer.ticket)
            .await
            .unwrap();
        let mut request = Open {
            owner: "mac".into(),
            offer,
            origin: "http://localhost:3000/".into(),
        };
        change(&mut request);
        http::send(&mut io, &request).await.unwrap();
        let response = http::receive::<Result<String, ActionError>>(&mut io)
            .await
            .unwrap();
        assert_eq!(response, Err(expected), "{}", request.origin);
        assert!(pair.server.host.snapshot().plugins["browser"]["share"].is_null());
    }

    timeout(Duration::from_secs(8), async {
        let pair = Pair::new().await;
        for origin in [
            "http://10.0.0.1/",
            "http://127.0.0.2/",
            "http://127.1/",
            "http://2130706433/",
            "https://localhost.example/",
            "http://user@localhost/",
            "file:///app",
            "http://localhost:0/",
            "http://localhost:3000/orders",
            "http://localhost:3000/?secret=1",
        ] {
            reject(
                &pair,
                |request| request.origin = origin.into(),
                ActionError::InvalidPayload,
            )
            .await;
        }
        let changes: [fn(&mut Open); 5] = [
            |r| r.owner = "other".into(),
            |r| r.offer.scope = "f".repeat(64),
            |r| r.offer.revision += 1,
            |r| r.offer.writer = "other".into(),
            |r| r.offer.ticket.clear(),
        ];
        for change in changes {
            reject(&pair, change, ActionError::Forbidden).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replacements_close_the_previous_stream_and_cannot_outlive_a_group_change() {
    timeout(Duration::from_secs(8), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let base = pair.site(requests.clone()).await;
        let open = |path: &str| {
            let url = format!("{base}{path}");
            let network = pair.primary.clone();
            async move {
                phone::open_direct(&network, "mac", &url, offer(&network).await)
                    .await
                    .unwrap()
            }
        };
        let (old, first) = open("/one").await;
        let old = Browser::start(old, "/one").await;
        let mut stream = old.get("/pending").send().await.unwrap();
        assert_eq!(stream.chunk().await.unwrap().unwrap(), "first");
        let (fresh, second) = open("/two").await;
        assert_ne!(first, second);
        assert!(!matches!(stream.chunk().await, Ok(Some(_))));
        assert_eq!(
            pair.server
                .network
                .dispatch("mac", action("revoke", json!(first)))
                .await,
            Err(ActionError::Unavailable)
        );
        let fresh = Browser::start(fresh, "/two").await;
        let mut stream = fresh.get("/pending").send().await.unwrap();
        assert_eq!(stream.chunk().await.unwrap().unwrap(), "first");
        let stale = offer(&pair.primary).await;
        pair.server
            .host
            .publish("settings", json!({"scope":"f".repeat(64)}))
            .unwrap();
        assert!(!matches!(stream.chunk().await, Ok(Some(_))));
        drop(
            pair.server
                .host
                .subscribe()
                .wait_for(|s| s.plugins["browser"]["share"].is_null())
                .await
                .unwrap(),
        );
        assert!(
            phone::open_direct(&pair.primary, "mac", &format!("{base}/"), stale)
                .await
                .is_err()
        );
        assert_eq!(requests.load(Ordering::SeqCst), 2);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_https_connection_never_retries_the_site_as_plaintext() {
    timeout(Duration::from_secs(8), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let base = pair.site(requests.clone()).await;
        let url = format!("{base}/app?q=1#here");
        let tls = url.replacen("http://", "https://", 1);
        let id = pair.share(&tls, None).await;
        let browser = Browser::open(&pair, &id).await;
        let failed = browser
            .client
            .post(format!("{}/submit", browser.origin))
            .header(header::COOKIE, &browser.cookie)
            .body("test")
            .send()
            .await
            .unwrap();
        assert_eq!(failed.status(), StatusCode::BAD_GATEWAY);
        assert_eq!(failed.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(failed.bytes().await.unwrap(), "502 Bad Gateway");
        assert_eq!(requests.load(Ordering::SeqCst), 0);

        // The same server only accepts a request after explicit re-approval.
        let next = pair.share(&url, Some(&id)).await;
        let fresh = Browser::open(&pair, &next).await;
        assert_eq!(
            fresh.get("/").send().await.unwrap().status(),
            StatusCode::OK
        );
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn localhost_keeps_its_host_headers_and_byte_ranges_without_accepting_other_origins() {
    timeout(Duration::from_secs(8), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let base = pair
            .site(requests.clone())
            .await
            .replace("127.0.0.1", "localhost");
        let grant = pair.share(&format!("{base}/app?q=1#here"), None).await;
        let browser = Browser::open(&pair, &grant).await;
        let mut socket = TcpStream::connect(browser.addr).await.unwrap();
        let host = browser.origin.trim_start_matches("http://");
        let request = format!(
            "GET / HTTP/1.1\r\nHost: {host}\r\nCookie: {}\r\nX-Large: {}\r\n\r\n",
            browser.cookie,
            "a".repeat(http::HEAD_LIMIT as usize)
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut status = [0; 12];
        socket.read_exact(&mut status).await.unwrap();
        assert_eq!(&status, b"HTTP/1.1 431");
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        let reply = browser
            .get("/test")
            .header(header::ORIGIN, &browser.origin)
            .header(header::REFERER, format!("{}/app?q=1", browser.origin))
            .send()
            .await
            .unwrap();
        let echo: Value = serde_json::from_slice(&reply.bytes().await.unwrap()).unwrap();
        assert_eq!(echo["host"], base.trim_start_matches("http://"));
        assert_eq!(echo["origin"], base);
        assert_eq!(echo["referer"], format!("{base}/app?q=1"));
        // The same port on 127.0.0.1 is still a different origin.
        assert_eq!(
            browser.get("/redirect").send().await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let part = browser
            .get("/range")
            .header(header::RANGE, "bytes=4-7")
            .header(header::IF_RANGE, "\"revision\"")
            .send()
            .await
            .unwrap();
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.headers()[header::CONTENT_RANGE], "bytes 4-7/12");
        assert_eq!(part.headers()[header::ETAG], "\"revision\"");
        assert_eq!(part.bytes().await.unwrap().as_ref(), &[0, 127, 128, 255]);
        assert_eq!(requests.load(Ordering::SeqCst), 3);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forgetting_a_managed_phone_invalidates_its_site_grant() {
    for direct in [false, true] {
        forget(direct).await;
    }
}

async fn forget(direct: bool) {
    timeout(Duration::from_secs(8), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
        let mut tasks = JoinSet::new();
        let router =
            Relay::new(&json!([{"left":"1".repeat(64),"right":"2".repeat(64)}]).to_string())
                .unwrap();
        tasks.spawn(async move { router.serve(listener).await.unwrap() });
        let server = Server::in_memory(Config::local()).unwrap();
        let mut owner = Network::server(server.host.clone(), Config::local()).unwrap();
        Grants::default()
            .install_local(&mut owner, server.host.clone())
            .unwrap();
        let endpoint = Endpoint::new(&relay, &"1".repeat(64), &"b".repeat(64)).unwrap();
        let devices = owner
            .register_phones([("mobile".to_owned(), endpoint)].into())
            .unwrap();
        let link = BASE64_URL_SAFE_NO_PAD.encode(json!({
            "id":"mobile","kind":"phone","group":"a".repeat(32),"relay":relay,
            "peers":[{"id":"desktop","kind":"server","token":"2".repeat(64),"key":"b".repeat(64)}]
        }).to_string());
        let phone = Arc::new(
            Network::mobile(&Url::parse(&format!("inf.codes://pair#{link}")).unwrap()).unwrap(),
        );
        let owner = Arc::new(owner);
        tasks.spawn(owner.clone().run());
        tasks.spawn(phone.clone().run());
        drop(
            owner
                .subscribe()
                .wait_for(|v| v.connected_devices().count() == 1)
                .await
                .unwrap(),
        );
        let site = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", site.local_addr().unwrap());
        let result = owner
            .dispatch(
                "desktop",
                action(
                    "share",
                    json!({
                        "phone":"mobile","url":url
                    }),
                ),
            )
            .await
            .unwrap();
        let grant = result["id"].as_str().unwrap();
        let mut views = phone.subscribe();
        drop(
            views
                .wait_for(|v| {
                    v.nodes["desktop"]
                        .snapshot
                        .as_ref()
                        .is_some_and(|s| s.plugins["browser"]["share"]["id"] == grant)
                })
                .await
                .unwrap(),
        );
        let _preview = if direct {
            let offer = Offer::current(
                views.borrow().nodes["desktop"].snapshot.as_ref().unwrap(),
                "desktop",
            )
            .unwrap();
            phone::open_direct(&phone, "desktop", &url, offer)
                .await
                .unwrap()
                .0
        } else {
            phone::open(&phone, "desktop", grant).await.unwrap()
        };
        devices.revoke("mobile", || true).unwrap();
        drop(
            server
                .host
                .subscribe()
                .wait_for(|s| s.plugins["browser"]["share"].is_null())
                .await
                .unwrap(),
        );
        drop(
            views
                .wait_for(|v| !v.nodes["desktop"].online)
                .await
                .unwrap(),
        );
        assert!(phone::open(&phone, "desktop", grant).await.is_err());
        assert!(owner.subscribe().borrow().devices.is_empty());
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bounded_incomplete_uploads_do_not_reach_the_site_or_block_reads() {
    timeout(Duration::from_secs(8), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let base = pair.site(requests.clone()).await;
        let grant = pair.share(&format!("{base}/app?q=1#here"), None).await;
        let browser = Browser::open(&pair, &grant).await;
        let host = browser.origin.trim_start_matches("http://");
        let request = format!(
            "POST /submit HTTP/1.1\r\nHost: {host}\r\nCookie: {}\r\nContent-Length: {}\r\nExpect: 100-continue\r\n\r\n",
            browser.cookie, http::UPLOAD_LIMIT
        );
        let mut held = Vec::new();
        for _ in 0..http::UPLOAD_BUDGET / http::UPLOAD_LIMIT {
            let mut socket = TcpStream::connect(browser.addr).await.unwrap();
            socket.write_all(request.as_bytes()).await.unwrap();
            let mut line = [0; 12];
            socket.read_exact(&mut line).await.unwrap();
            assert_eq!(&line, b"HTTP/1.1 100");
            held.push(socket);
        }
        let response = browser.client.post(format!("{}/submit", browser.origin))
            .header(header::COOKIE, &browser.cookie)
            .body("small").send().await.unwrap();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        assert_eq!(browser.get("/live").send().await.unwrap().status(), StatusCode::OK);
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        pair.revoke(&grant).await;
        for mut socket in held {
            let mut rest = Vec::new();
            let _ = socket.read_to_end(&mut rest).await;
        }
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    }).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn authenticated_http_is_scoped_to_one_phone_one_origin_and_one_lifetime() {
    timeout(Duration::from_secs(12), async {
        let mut pair = Pair::new().await;
        let requests = Arc::new(AtomicUsize::new(0));
        let base = pair.site(requests.clone()).await;
        let url = format!("{base}/app?q=1#here");
        assert!(
            pair.primary
                .dispatch("mac", action("share", json!({"phone":"phone","url":url})))
                .await
                .is_err()
        );
        let id = pair.share(&url, None).await;
        assert!(approved(&pair.server.host.snapshot(), "other", &id).is_none());
        assert!(matches!(
            pair.sibling.open_tunnel("mac", "browser", &id).await,
            Err(ActionError::Forbidden)
        ));
        assert!(phone::open(&pair.primary, "mac", "wrong").await.is_err());
        assert!(
            pair.primary
                .dispatch("mac", action("revoke", json!(id)))
                .await
                .is_err()
        );
        let browser = Browser::open(&pair, &id).await;
        for denied in [
            browser.client.get(&browser.origin),
            browser.get("/").header(header::HOST, "other.invalid"),
            browser
                .get("/")
                .header(header::ORIGIN, "http://other.invalid"),
            browser
                .get("/")
                .header(header::REFERER, format!("{}1/", browser.origin)),
            browser.get("/").header("sec-fetch-site", "cross-site"),
            browser.get("/").header("service-worker", "script"),
            browser.get("//other.invalid"),
        ] {
            assert!(denied.send().await.unwrap().status().is_client_error());
        }
        let mut raw = TcpStream::connect(browser.addr).await.unwrap();
        let host = browser.origin.trim_start_matches("http://");
        let request = format!(
            "POST / HTTP/1.1\r\nHost: {host}\r\nCookie: {}\r\nContent-Length: {}\r\n\r\n",
            browser.cookie,
            http::UPLOAD_LIMIT + 1
        );
        raw.write_all(request.as_bytes()).await.unwrap();
        let mut line = [0; 12];
        raw.read_exact(&mut line).await.unwrap();
        assert_eq!(&line, b"HTTP/1.1 413");
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        let response = browser
            .client
            .post(format!("{}/submit?q=yes", browser.origin))
            .header(header::COOKIE, format!("{}; site=1", browser.cookie))
            .header(header::ORIGIN, &browser.origin)
            .header("x-inf-preview", "private")
            .header("x-forwarded-host", "elsewhere")
            .body(vec![42; 256 * 1024 + 9])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let headers = response.headers();
        assert_eq!(headers.get_all(header::SET_COOKIE).iter().count(), 1);
        assert_eq!(headers[header::SET_COOKIE], "site=1; Path=/");
        assert!(!headers.contains_key("access-control-allow-origin"));
        assert!(headers.contains_key(header::CONTENT_SECURITY_POLICY));
        let echo: Value = serde_json::from_slice(&response.bytes().await.unwrap()).unwrap();
        assert_eq!(
            echo,
            json!({
                "method":"POST", "host":base.trim_start_matches("http://"),
                "path":"/submit?q=yes","origin":base,"referer":null,"cookie":"site=1","secret":false,
                "forwarded":false,"bytes":256*1024+9
            })
        );
        let redirect = browser.get("/redirect").send().await.unwrap();
        assert_eq!(redirect.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(redirect.headers()[header::LOCATION], "/next?q=1#part");
        assert_eq!(
            browser.get("/away").send().await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let mut stream = browser.get("/pending").send().await.unwrap();
        assert_eq!(stream.chunk().await.unwrap().unwrap(), "first");
        assert!(
            browser
                .get("/parallel")
                .send()
                .await
                .unwrap()
                .status()
                .is_success()
        );
        assert_eq!(
            pair.server
                .network
                .dispatch("mac", action("share", json!({"phone":"phone","url":url})))
                .await,
            Err(ActionError::Busy)
        );
        let other = pair.site(requests.clone()).await;
        let next = pair
            .share(&format!("{other}/app?q=1#here"), Some(&id))
            .await;
        assert!(!matches!(stream.chunk().await, Ok(Some(_))));
        assert!(
            pair.server
                .network
                .dispatch("mac", action("revoke", json!(id)))
                .await
                .is_err()
        );
        assert!(phone::open(&pair.primary, "mac", &id).await.is_err());
        let fresh = Browser::open(&pair, &next).await;
        let unauthorized = fresh
            .client
            .get(&fresh.origin)
            .header(header::COOKIE, browser.cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(unauthorized.status(), StatusCode::FORBIDDEN);
        let mut stream = fresh.get("/pending").send().await.unwrap();
        assert_eq!(stream.chunk().await.unwrap().unwrap(), "first");
        pair.revoke(&next).await;
        assert!(!matches!(stream.chunk().await, Ok(Some(_))));
        assert!(
            pair.primary
                .dispatch(
                    "mac",
                    Action {
                        plugin: "node".into(),
                        action: "ping".into(),
                        payload: Value::Null
                    }
                )
                .await
                .is_ok()
        );
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn upgraded_websockets_close_when_access_or_the_plugin_is_revoked() {
    timeout(Duration::from_secs(10), async {
        let pair = Pair::new().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/app?q=1#here", listener.local_addr().unwrap());
        for (direct, disable) in [(false, false), (true, false), (true, true)] {
            let (browser, grant) = if direct {
                let (preview, grant) =
                    phone::open_direct(&pair.primary, "mac", &url, offer(&pair.primary).await)
                        .await
                        .unwrap();
                (Browser::start(preview, "/app?q=1#here").await, grant)
            } else {
                let grant = pair.share(&url, None).await;
                (Browser::open(&pair, &grant).await, grant)
            };
            let socket = format!("ws://{}/hmr", browser.origin.trim_start_matches("http://"));
            let mut req = socket.into_client_request().unwrap();
            req.headers_mut()
                .insert(header::ORIGIN, browser.origin.parse().unwrap());
            req.headers_mut()
                .insert(header::COOKIE, browser.cookie.parse().unwrap());
            let stream = TcpStream::connect(browser.addr).await.unwrap();
            let accepted = async {
                accept_async(listener.accept().await.unwrap().0)
                    .await
                    .unwrap()
            };
            let (mut site, client) = tokio::join!(accepted, client_async(req, stream));
            let (mut client, _) = client.unwrap();
            client.send(Message::text("hello")).await.unwrap();
            assert_eq!(site.next().await.unwrap().unwrap(), Message::text("hello"));
            site.send(Message::binary(vec![1, 2, 3])).await.unwrap();
            assert_eq!(
                client.next().await.unwrap().unwrap(),
                Message::binary(vec![1, 2, 3])
            );
            if disable {
                pair.server
                    .host
                    .dispatch(Action {
                        plugin: "plugins".into(),
                        action: "disable".into(),
                        payload: json!({"id":"browser"}),
                    })
                    .unwrap();
            } else {
                let revision = pair.server.host.snapshot().revision;
                pair.revoke(&grant).await;
                drop(
                    pair.primary
                        .subscribe()
                        .wait_for(|v| {
                            v.nodes["mac"].snapshot.as_ref().is_some_and(|s| {
                                s.revision > revision && s.plugins["browser"]["share"].is_null()
                            })
                        })
                        .await
                        .unwrap(),
                );
            }
            assert!(!matches!(
                site.next().await,
                Some(Ok(Message::Text(_) | Message::Binary(_)))
            ));
            assert!(!matches!(
                client.next().await,
                Some(Ok(Message::Text(_) | Message::Binary(_)))
            ));
        }
        drop(
            pair.server
                .host
                .subscribe()
                .wait_for(|s| s.plugins["browser"]["share"].is_null())
                .await
                .unwrap(),
        );
        assert_eq!(
            pair.server
                .network
                .dispatch("mac", action("share", json!({"phone":"phone","url":url})))
                .await,
            Err(ActionError::Unavailable)
        );
    })
    .await
    .unwrap();
}
