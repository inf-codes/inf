//! The only place that dials the approved site's port. Never take a host,
//! scheme, port or proxy from a request, a redirect or the environment.
use super::http::{self, HEAD_LIMIT, HEAD_TIMEOUT, STREAM_WINDOW, Scope, WINDOW};
use hyper::{
    Method, Request, Response, StatusCode,
    body::Incoming,
    ext::Protocol,
    header::{self, HeaderValue},
    rt::Executor,
    server::conn::http2,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use reqwest::{Body, Client};
use std::{
    convert::Infallible,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{DuplexStream, copy_bidirectional},
    sync::Semaphore,
    time::timeout,
};
use url::{Position, Url};

pub async fn serve(url: Url, io: DuplexStream) {
    #[expect(deprecated, reason = "Use the same rustls provider as the relay")]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let port = url.port_or_known_default().expect("HTTP port");
    let Ok(client) = Client::builder()
        .no_proxy()
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(5))
        .resolve_to_addrs(
            "localhost",
            &[
                SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
                SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
            ],
        )
        .build()
    else {
        return;
    };
    let (_owner, scope) = Scope::new();
    let exec = scope.clone();
    let budget = Arc::new(Semaphore::new(http::UPLOAD_BUDGET));
    let service = service_fn(move |request| {
        let client = client.clone();
        let url = url.clone();
        let exec = exec.clone();
        let budget = budget.clone();
        async move {
            let response =
                match timeout(HEAD_TIMEOUT, forward(client, url, request, exec, &budget)).await {
                    Ok(Ok(response)) => response,
                    Ok(Err(status)) => error(status),
                    Err(_) => error(StatusCode::GATEWAY_TIMEOUT),
                };
            Ok::<_, Infallible>(response)
        }
    });
    let _ = http2::Builder::new(scope)
        .max_concurrent_streams(16)
        .initial_connection_window_size(WINDOW)
        .initial_stream_window_size(STREAM_WINDOW)
        .max_header_list_size(HEAD_LIMIT)
        .max_send_buf_size(64 * 1024)
        .enable_connect_protocol()
        .serve_connection(TokioIo::new(io), service)
        .await;
}

fn error(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Body::from(status.as_str().to_owned()));
    *response.status_mut() = status;
    response
}

fn destination(origin: &Url, path: &str) -> Option<Url> {
    let url = origin.join(path).ok()?;
    (origin.origin() == url.origin() && url.username().is_empty() && url.password().is_none())
        .then_some(url)
}

async fn forward(
    client: Client,
    origin: Url,
    mut request: Request<Incoming>,
    scope: Scope,
    budget: &Semaphore,
) -> Result<Response<Body>, StatusCode> {
    let path = http::path(request.uri()).ok_or(StatusCode::BAD_REQUEST)?;
    let url = destination(&origin, path).ok_or(StatusCode::FORBIDDEN)?;
    let socket = request.method() == Method::CONNECT
        && request
            .extensions()
            .get::<Protocol>()
            .is_some_and(|p| p.as_str() == "websocket")
        && request.headers().contains_key(header::SEC_WEBSOCKET_KEY)
        && request
            .headers()
            .get(header::SEC_WEBSOCKET_VERSION)
            .is_some_and(|v| v == "13");
    let upgrade = socket.then(|| hyper::upgrade::on(&mut request));
    let (mut parts, body) = request.into_parts();
    http::strip_hop_headers(&mut parts.headers);
    if socket {
        parts.method = Method::GET;
        parts
            .headers
            .insert(header::UPGRADE, HeaderValue::from_static("websocket"));
        parts
            .headers
            .insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    } else if !matches!(
        parts.method,
        Method::GET
            | Method::HEAD
            | Method::POST
            | Method::PUT
            | Method::PATCH
            | Method::DELETE
            | Method::OPTIONS
    ) {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let (body, _reservation) = http::upload(body, &parts.headers, budget).await?;
    if socket && !body.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut builder = client
        .request(parts.method, url.clone())
        .headers(parts.headers);
    if !body.is_empty() {
        builder = builder.body(body);
    }
    let mut upstream = builder.send().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
    http::strip_hop_headers(upstream.headers_mut());
    if let Some(location) = upstream.headers().get(header::LOCATION) {
        let target = destination(
            &url,
            location.to_str().map_err(|_| StatusCode::BAD_GATEWAY)?,
        )
        .filter(|url| !url.path().starts_with("//"))
        .ok_or(StatusCode::FORBIDDEN)?;
        let value = HeaderValue::from_str(&target[Position::BeforePath..])
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        upstream.headers_mut().insert(header::LOCATION, value);
    }
    if upstream.status() != StatusCode::SWITCHING_PROTOCOLS {
        if socket && upstream.status().is_success() {
            return Err(StatusCode::BAD_GATEWAY);
        }
        return Ok(upstream.into());
    }
    let upgrade = upgrade.ok_or(StatusCode::BAD_GATEWAY)?;
    let mut response = Response::new(Body::default());
    *response.headers_mut() = std::mem::take(upstream.headers_mut());
    response.headers_mut().remove(header::CONTENT_LENGTH);
    scope.execute(async move {
        if let Ok((phone, mut site)) =
            tokio::try_join!(async { upgrade.await.map_err(|_| ()) }, async {
                upstream.upgrade().await.map_err(|_| ())
            })
        {
            let _ = copy_bidirectional(&mut TokioIo::new(phone), &mut site).await;
        }
    });
    Ok(response)
}
