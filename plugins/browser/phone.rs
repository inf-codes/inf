//! Native-only loopback endpoint for an isolated, unprivileged WebView.
//! A one-use header bootstraps a private HttpOnly cookie. Neither credential
//! is sent through the relay, placed in a URL or exposed to the workspace.
use super::http;

use http::{HEAD_LIMIT, HEAD_TIMEOUT, Offer, Open, STREAM_WINDOW, Scope, WINDOW};
use http_body_util::{BodyExt, Full, combinators::UnsyncBoxBody};
use hyper::{
    HeaderMap, Method, Request, Response, StatusCode, Version,
    body::{Bytes, Incoming},
    client::conn::http2::{self, SendRequest},
    ext::Protocol,
    header::{self, HeaderValue},
    rt::Executor,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use inf_codes_sync::{ActionError, Network, View};
use std::{
    convert::Infallible,
    net::Ipv4Addr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::{
    io::{DuplexStream, copy_bidirectional},
    net::TcpListener,
    sync::{Semaphore, watch},
    task::{JoinHandle, JoinSet},
    time::{Duration, sleep, timeout},
};
use url::{Position, Url};

const START: &str = "/.inf-preview/start";
const HEADER: &str = "x-inf-preview";
const COOKIE: &str = "__inf_preview";
type Body = UnsyncBoxBody<Bytes, hyper::Error>;
type Sender = SendRequest<Full<Bytes>>;

pub struct Preview {
    pub uri: String,
    pub key: String,
    pub url: String,
    task: JoinHandle<()>,
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn approved(view: &View, target: &str, grant: &str) -> Option<Url> {
    let node = view.nodes.get(target)?;
    let browser = node.snapshot.as_ref()?.plugins.get("browser")?;
    let share = &browser["share"];
    (node.online && browser["proxyVersion"] == 1 && share["id"] == grant)
        .then(|| http::local_url(share["url"].as_str()?))?
}

fn random<const N: usize>() -> Result<String, ActionError> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(hex::encode(bytes))
}

pub async fn open(
    network: &Arc<Network>,
    target: &str,
    grant: &str,
) -> Result<Preview, ActionError> {
    let site =
        approved(&network.subscribe().borrow(), target, grant).ok_or(ActionError::Forbidden)?;
    let first = connect(network, target, grant).await?;
    launch(network, target, grant, site, first, None).await
}

fn offered(view: &View, target: &str) -> Option<Offer> {
    let node = view.nodes.get(target)?;
    if view.phone_id.is_none() || !node.online {
        return None;
    }
    Offer::current(node.snapshot.as_ref()?, target)
}

fn active(view: &View, target: &str, grant: &str, offer: &Offer) -> bool {
    let Some(current) = offered(view, target) else {
        return false;
    };
    let share = &view.nodes[target].snapshot.as_ref().unwrap().plugins["browser"]["share"];
    share["direct"] == true
        && share["id"] == grant
        && current.revision == offer.revision
        && current.writer == offer.writer
        && current.scope == offer.scope
}

/// One explicit action on this phone. Never retry a negotiation or resume it
/// on a replacement connection. The owner accepts only an origin, not a path.
pub async fn open_direct(
    network: &Arc<Network>,
    target: &str,
    url: &str,
    offer: Offer,
) -> Result<(Preview, String), ActionError> {
    let site = http::phone_url(url).ok_or(ActionError::InvalidPayload)?;
    let mut views = network.subscribe();
    if offered(&views.borrow(), target).as_ref() != Some(&offer) {
        return Err(ActionError::Forbidden);
    }
    let open = Open {
        owner: target.to_owned(),
        offer,
        origin: format!("{}/", site.origin().ascii_serialization()),
    };
    timeout(http::OPEN_TIMEOUT, async {
        let mut io = network
            .open_tunnel(target, "browser", &open.offer.ticket)
            .await?;
        http::send(&mut io, &open).await?;
        let grant = http::receive::<Result<String, ActionError>>(&mut io).await??;
        // The acknowledgement can cross the projected snapshot. Wait for
        // the owner to publish the same session before issuing credentials.
        let ready = views
            .wait_for(|view| offered(view, target).as_ref() != Some(&open.offer))
            .await
            .is_ok_and(|view| active(&view, target, &grant, &open.offer));
        if !ready {
            return Err(ActionError::Forbidden);
        }
        let first = link(io).await?;
        let preview = launch(network, target, &grant, site, first, Some(open.offer)).await?;
        Ok((preview, grant))
    })
    .await
    .map_err(|_| ActionError::OutcomeUnknown)?
}

async fn launch(
    network: &Arc<Network>,
    target: &str,
    grant: &str,
    site: Url,
    first: Link,
    direct: Option<Offer>,
) -> Result<Preview, ActionError> {
    let mut views = network.subscribe();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|_| ActionError::Failed)?;
    let port = listener
        .local_addr()
        .map_err(|_| ActionError::Failed)?
        .port();
    // WKWebView uses a fresh non-persistent data store. Chromium shares
    // cookies across ports, so give each Android WebView its own hostname.
    #[cfg(target_os = "ios")]
    let authority = format!("127.0.0.1:{port}");
    #[cfg(not(target_os = "ios"))]
    let authority = format!("p{}.localhost:{port}", random::<16>()?);
    let origin = format!("http://{authority}");
    let key = random::<32>()?;
    let uri = format!("{origin}{START}");
    let url = site.to_string();
    let (channel, link) = watch::channel(Some(first.route.clone()));
    let access = Arc::new(Access {
        site,
        authority,
        origin,
        key: key.clone(),
        cookie: random::<32>()?,
        used: AtomicBool::new(false),
        budget: Semaphore::new(http::UPLOAD_BUDGET),
        link,
    });
    let grant = grant.to_owned();
    let target = target.to_owned();
    let network = network.clone();
    let task = tokio::spawn(async move {
        if let Some(offer) = direct {
            tokio::select! {
                biased;
                _ = views.wait_for(|v| !active(v, &target, &grant, &offer)) => {},
                _ = first.connection => {},
                _ = accept(listener, access.clone()) => {},
            }
            return;
        }
        // Keep the WebView, its loopback origin and its DOM across a brief
        // network loss. Each HTTP request belongs to exactly one connection.
        let reconnect = async {
            let mut active = first;
            loop {
                tokio::select! {
                    biased;
                    _ = views.wait_for(|v| approved(v, &target, &grant).as_ref() != Some(&access.site)) => {},
                    _ = &mut active.connection => {},
                }
                channel.send_replace(None);
                drop(active);
                loop {
                    // A close can precede the snapshot that revokes the grant.
                    // Do not spin if the owner rejects the stream.
                    tokio::select! {
                        _ = views.wait_for(|v| v.nodes.get(&target).is_none_or(|n|
                            n.online && approved(v, &target, &grant).as_ref() != Some(&access.site)
                        )) => return,
                        _ = sleep(Duration::from_millis(250)) => {},
                    }
                    let ready = views
                        .wait_for(|v| v.nodes.get(&target).is_none_or(|node| node.online))
                        .await
                        .is_ok_and(|v| {
                            approved(&v, &target, &grant).as_ref() == Some(&access.site)
                        });
                    if !ready {
                        return;
                    }
                    if let Ok(next) = connect(&network, &target, &grant).await {
                        channel.send_replace(Some(next.route.clone()));
                        active = next;
                        break;
                    }
                }
            }
        };
        tokio::select! {
            _ = reconnect => {},
            _ = accept(listener, access.clone()) => {},
        }
    });
    Ok(Preview {
        uri,
        key,
        url,
        task,
    })
}

struct Link {
    _owner: watch::Sender<()>,
    route: (Sender, Scope),
    connection: http2::Connection<TokioIo<DuplexStream>, Full<Bytes>, Scope>,
}

async fn connect(network: &Network, target: &str, grant: &str) -> Result<Link, ActionError> {
    let io = network.open_tunnel(target, "browser", grant).await?;
    link(io).await
}

async fn link(io: DuplexStream) -> Result<Link, ActionError> {
    let (owner, scope) = Scope::new();
    let (sender, connection) = http2::Builder::new(scope.clone())
        .initial_connection_window_size(WINDOW)
        .initial_stream_window_size(STREAM_WINDOW)
        .max_header_list_size(HEAD_LIMIT)
        .max_send_buf_size(64 * 1024)
        .handshake::<_, Full<Bytes>>(TokioIo::new(io))
        .await
        .map_err(|_| ActionError::Offline)?;
    Ok(Link {
        _owner: owner,
        route: (sender, scope),
        connection,
    })
}

struct Access {
    site: Url,
    authority: String,
    origin: String,
    key: String,
    cookie: String,
    used: AtomicBool,
    budget: Semaphore,
    link: watch::Receiver<Option<(Sender, Scope)>>,
}

async fn accept(listener: TcpListener, access: Arc<Access>) {
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            Some(_) = clients.join_next(), if !clients.is_empty() => {},
            result = listener.accept(), if clients.len() < 24 => {
                let Ok((stream, _)) = result else { return };
                let _ = stream.set_nodelay(true);
                let access = access.clone();
                clients.spawn(async move {
                    let service = service_fn(move |request| {
                        let access = access.clone();
                        async move {
                            let response = match timeout(HEAD_TIMEOUT, access.request(request)).await {
                                Ok(Ok(response)) => response,
                                Ok(Err(status)) => error(status),
                                Err(_) => error(StatusCode::GATEWAY_TIMEOUT),
                            };
                            Ok::<_, Infallible>(response)
                        }
                    });
                    let _ = http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(HEAD_TIMEOUT)
                        .max_buf_size(HEAD_LIMIT as usize)
                        .serve_connection(TokioIo::new(stream), service)
                        .with_upgrades().await;
                });
            }
        }
    }
}

fn error(status: StatusCode) -> Response<Body> {
    http::error(status).map(|body| {
        Full::new(body)
            .map_err(|never| match never {})
            .boxed_unsync()
    })
}

impl Access {
    fn launch(&self, headers: &HeaderMap) -> Result<Response<Body>, StatusCode> {
        if headers
            .get(HEADER)
            .is_none_or(|value| value != self.key.as_str())
            || self.used.swap(true, Ordering::AcqRel)
        {
            return Err(StatusCode::FORBIDDEN);
        }
        let mut response = error(StatusCode::SEE_OTHER);
        let headers = response.headers_mut();
        headers.insert(
            header::LOCATION,
            HeaderValue::from_str(&self.site[Position::BeforePath..])
                .map_err(|_| StatusCode::BAD_REQUEST)?,
        );
        headers.insert(
            header::SET_COOKIE,
            HeaderValue::from_str(&format!(
                "{COOKIE}={}; Path=/; HttpOnly; SameSite=Strict",
                self.cookie
            ))
            .map_err(|_| StatusCode::BAD_REQUEST)?,
        );
        Ok(response)
    }

    fn authenticate(&self, headers: &mut HeaderMap) -> Result<(), StatusCode> {
        let mut allowed = false;
        let mut site = Vec::new();
        for value in headers.get_all(header::COOKIE) {
            for pair in value
                .to_str()
                .map_err(|_| StatusCode::BAD_REQUEST)?
                .split(';')
            {
                let pair = pair.trim();
                if let Some((name, value)) = pair.split_once('=')
                    && name.trim() == COOKIE
                {
                    allowed |= value == self.cookie;
                } else if !pair.is_empty() {
                    site.push(pair);
                }
            }
        }
        if !allowed {
            return Err(StatusCode::FORBIDDEN);
        }
        let site = site.join("; ");
        headers.remove(header::COOKIE);
        if !site.is_empty() {
            headers.insert(
                header::COOKIE,
                HeaderValue::from_str(&site).map_err(|_| StatusCode::BAD_REQUEST)?,
            );
        }
        Ok(())
    }

    fn map_origin(&self, headers: &mut HeaderMap, socket: bool) -> Result<(), StatusCode> {
        let site = &self.site[..Position::BeforePath];
        if let Some(origin) = headers.get(header::ORIGIN) {
            if origin != self.origin.as_str() {
                return Err(StatusCode::FORBIDDEN);
            }
            headers.insert(
                header::ORIGIN,
                HeaderValue::from_str(site).map_err(|_| StatusCode::BAD_REQUEST)?,
            );
        } else if socket {
            return Err(StatusCode::FORBIDDEN);
        }
        if let Some(value) = headers.get(header::REFERER) {
            let path = value
                .to_str()
                .ok()
                .and_then(|v| v.strip_prefix(&self.origin))
                .filter(|p| p.starts_with('/'))
                .ok_or(StatusCode::FORBIDDEN)?;
            let referer = HeaderValue::from_str(&format!("{site}{path}"))
                .map_err(|_| StatusCode::BAD_REQUEST)?;
            headers.insert(header::REFERER, referer);
        }
        Ok(())
    }

    async fn request(&self, mut req: Request<Incoming>) -> Result<Response<Body>, StatusCode> {
        let path = http::path(req.uri()).ok_or(StatusCode::BAD_REQUEST)?;
        let headers = req.headers();
        if req.uri().authority().is_some()
            || req.uri().scheme().is_some()
            || headers
                .get(header::HOST)
                .is_none_or(|v| v != self.authority.as_str())
            || headers
                .get("sec-fetch-site")
                .is_some_and(|v| v != "same-origin" && v != "none")
            || headers.contains_key("service-worker")
        {
            return Err(StatusCode::FORBIDDEN);
        }
        if req.method() == Method::GET && path == START && headers.contains_key(HEADER) {
            return self.launch(headers);
        }
        let socket = headers
            .get(header::UPGRADE)
            .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"))
            && req.method() == Method::GET;
        if req.method() == Method::CONNECT || (!socket && headers.contains_key(header::UPGRADE)) {
            return Err(StatusCode::METHOD_NOT_ALLOWED);
        }
        let uri = format!("{}{path}", &self.site[..Position::BeforePath]);
        let upgrade = socket.then(|| hyper::upgrade::on(&mut req));
        let (mut parts, body) = req.into_parts();
        self.authenticate(&mut parts.headers)?;
        self.map_origin(&mut parts.headers, socket)?;
        let (mut sender, scope) = self
            .link
            .borrow()
            .clone()
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
        http::strip_hop_headers(&mut parts.headers);
        let (body, _reservation) = http::upload(body, &parts.headers, &self.budget).await?;
        parts.version = Version::HTTP_2;
        parts.uri = uri.parse().map_err(|_| StatusCode::BAD_REQUEST)?;
        parts.extensions.clear();
        if socket {
            if !body.is_empty() {
                return Err(StatusCode::BAD_REQUEST);
            }
            parts.method = Method::CONNECT;
            parts.headers.remove(header::CONTENT_LENGTH);
            parts.extensions.insert(Protocol::from_static("websocket"));
        }
        sender.ready().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
        let mut response = sender
            .send_request(Request::from_parts(parts, Full::new(body)))
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        *response.version_mut() = Version::HTTP_11;
        let headers = response.headers_mut();
        http::strip_hop_headers(headers);
        self.isolate(headers)?;
        if let Some(browser) = upgrade
            && response.status() == StatusCode::OK
        {
            let site = hyper::upgrade::on(&mut response);
            *response.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
            let headers = response.headers_mut();
            headers.remove(header::CONTENT_LENGTH);
            headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
            headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
            scope.execute(async move {
                if let Ok((browser, site)) = tokio::try_join!(browser, site) {
                    let _ = copy_bidirectional(&mut TokioIo::new(browser), &mut TokioIo::new(site))
                        .await;
                }
            });
        }
        Ok(response.map(BodyExt::boxed_unsync))
    }

    fn isolate(&self, headers: &mut HeaderMap) -> Result<(), StatusCode> {
        let cookies = headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|value| {
                let mut fields = value.to_str().ok()?.split(';');
                let first = fields.next()?;
                if first.split_once('=')?.0.trim() == COOKIE {
                    return None;
                }
                let mut cookie = first.to_owned();
                for field in fields {
                    if !field
                        .split('=')
                        .next()?
                        .trim()
                        .eq_ignore_ascii_case("domain")
                    {
                        cookie.push(';');
                        cookie.push_str(field);
                    }
                }
                HeaderValue::from_str(&cookie).ok()
            })
            .collect::<Vec<_>>();
        headers.remove(header::SET_COOKIE);
        for value in cookies {
            headers.append(header::SET_COOKIE, value);
        }
        for name in [
            "access-control-allow-origin",
            "access-control-allow-credentials",
            "access-control-allow-private-network",
            "alt-svc",
            "refresh",
            "link",
            "clear-site-data",
            "report-to",
            "reporting-endpoints",
            "nel",
        ] {
            headers.remove(name);
        }
        let policy = format!(
            "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self' ws://{}; form-action 'self'; frame-ancestors 'none'; frame-src 'none'; base-uri 'self'; object-src 'none'; worker-src 'none'",
            self.authority
        );
        headers.append(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_str(&policy).map_err(|_| StatusCode::BAD_GATEWAY)?,
        );
        headers.insert(
            "cross-origin-resource-policy",
            HeaderValue::from_static("same-origin"),
        );
        headers.insert("referrer-policy", HeaderValue::from_static("same-origin"));
        headers.insert(
            "permissions-policy",
            HeaderValue::from_static(
                "camera=(), microphone=(), geolocation=(), display-capture=(), usb=()",
            ),
        );
        Ok(())
    }
}
