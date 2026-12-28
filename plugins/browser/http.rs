//! HTTP boundaries shared by the phone's isolated listener and the owner.
use http_body_util::BodyExt;
use hyper::{
    HeaderMap, Response, StatusCode, Uri,
    body::{Body, Bytes, Incoming},
    header,
    rt::Executor,
};
use inf_codes_sync::{ActionError, Snapshot};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream},
    sync::{Semaphore, SemaphorePermit, watch},
};
use url::{Host, Url};

pub const HEAD_LIMIT: u32 = 48 * 1024;
pub const UPLOAD_LIMIT: usize = 4 * 1024 * 1024;
pub const UPLOAD_BUDGET: usize = 3 * UPLOAD_LIMIT;
pub const WINDOW: u32 = 192 * 1024;
pub const STREAM_WINDOW: u32 = 128 * 1024;
pub const HEAD_TIMEOUT: Duration = Duration::from_secs(30);

// The offer is a compare-and-swap condition, not authority. The tunnel
// authenticates the peers. An unrelated chat update cannot stale the offer.
#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Offer {
    pub ticket: String,
    pub scope: String,
    pub revision: u64,
    pub writer: String,
}

impl Offer {
    pub fn current(snapshot: &Snapshot, target: &str) -> Option<Self> {
        let plugins = &snapshot.plugins;
        let browser = plugins.get("browser")?;
        let entry = &plugins.get("plugins")?["browser"];
        if plugins.get("node")?["id"] != target
            || browser["proxyVersion"] != 1
            || entry["status"] != "enabled"
            || !entry["digest"].is_null()
        {
            return None;
        }
        Some(Self {
            ticket: browser["open"].as_str()?.to_owned(),
            scope: plugins.get("settings")?["scope"].as_str()?.to_owned(),
            revision: entry["revision"].as_u64()?,
            writer: entry["writer"].as_str()?.to_owned(),
        })
    }
}

// Only an offered tunnel has this bounded preface before HTTP/2. Keep the
// path, query and fragment on the phone until the WebView makes a request.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Open {
    pub owner: String,
    pub offer: Offer,
    pub origin: String,
}

pub const OPEN_TIMEOUT: Duration = Duration::from_secs(10);

pub async fn send(io: &mut DuplexStream, value: &impl Serialize) -> Result<(), ActionError> {
    let data = serde_json::to_vec(value).map_err(|_| ActionError::Failed)?;
    if data.len() > 1024 {
        return Err(ActionError::InvalidPayload);
    }
    io.write_u16(data.len() as u16)
        .await
        .map_err(|_| ActionError::Offline)?;
    io.write_all(&data).await.map_err(|_| ActionError::Offline)
}

pub async fn receive<T: DeserializeOwned>(io: &mut DuplexStream) -> Result<T, ActionError> {
    let size = io.read_u16().await.map_err(|_| ActionError::Offline)? as usize;
    if size > 1024 {
        return Err(ActionError::InvalidPayload);
    }
    let mut data = vec![0; size];
    io.read_exact(&mut data)
        .await
        .map_err(|_| ActionError::Offline)?;
    serde_json::from_slice(&data).map_err(|_| ActionError::InvalidPayload)
}

// Make a gateway failure a visible, non-cacheable response. In particular,
// a failed TLS connection never falls back to plain HTTP.
pub fn error(status: StatusCode) -> Response<Bytes> {
    let mut response = Response::new(Bytes::from(status.to_string()));
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

// Validate the full upload before a mutation can reach the site. Leave
// room for reads and control traffic even if every HTTP stream uploads.
pub async fn upload<'a>(
    mut body: Incoming,
    headers: &HeaderMap,
    budget: &'a Semaphore,
) -> Result<(Bytes, SemaphorePermit<'a>), StatusCode> {
    let length = headers
        .get(header::CONTENT_LENGTH)
        .map(|v| {
            v.to_str()
                .ok()
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or(StatusCode::BAD_REQUEST)
        })
        .transpose()?;
    let limit = length.unwrap_or_else(|| {
        if body.is_end_stream() {
            0
        } else {
            UPLOAD_LIMIT
        }
    });
    if limit > UPLOAD_LIMIT {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let reservation = budget
        .try_acquire_many(limit as u32)
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let mut buffer = Vec::with_capacity(length.unwrap_or(0));
    while let Some(frame) = body.frame().await {
        if let Ok(data) = frame.map_err(|_| StatusCode::BAD_REQUEST)?.into_data() {
            if data.len() > limit - buffer.len() {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            buffer.extend_from_slice(&data);
        }
    }
    if length.is_some_and(|len| len != buffer.len()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok((Bytes::from(buffer), reservation))
}

pub fn local_url(input: &str) -> Option<Url> {
    if input.len() > 4096 || input.chars().any(char::is_control) || input.contains('\\') {
        return None;
    }
    let url = Url::parse(input).ok()?;
    let local = match url.host()? {
        Host::Domain(name) => name == "localhost",
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
    };
    (local
        && matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port() != Some(0)
        && !url.path().starts_with("//"))
    .then_some(url)
}

pub fn phone_url(input: &str) -> Option<Url> {
    let url = local_url(input)?;
    // Require canonical input from the trusted address bar. In particular,
    // do not reinterpret a numeric host, userinfo, or a malformed authority.
    (input == url.as_str() && matches!(url.host_str()?, "localhost" | "127.0.0.1")).then_some(url)
}

pub fn path(uri: &Uri) -> Option<&str> {
    let path = uri.path_and_query()?.as_str();
    (path.len() <= 16 * 1024
        && path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\'))
    .then_some(path)
}

// No proxy credentials, connection-specific headers or untrusted routing
// hints may cross the HTTP/1 <-> HTTP/2 boundary in either direction.
pub fn strip_hop_headers(headers: &mut HeaderMap) {
    let named: Vec<_> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|name| name.trim().parse::<header::HeaderName>().ok())
        .collect();
    for key in named {
        headers.remove(key);
    }
    for key in [
        "connection",
        "keep-alive",
        "transfer-encoding",
        "te",
        "trailer",
        "upgrade",
        "proxy-connection",
        "proxy-authorization",
        "proxy-authenticate",
        "expect",
        "host",
        "forwarded",
        "x-forwarded-host",
        "x-forwarded-for",
        "x-forwarded-port",
        "x-forwarded-proto",
        "x-original-url",
        "x-rewrite-url",
        "x-inf-preview",
    ] {
        headers.remove(key);
    }
}

// Hyper spawns a task per HTTP/2 stream, including upgraded WebSockets.
// The owning tunnel drops the sender on close, revoke or network loss.
#[derive(Clone)]
pub struct Scope(watch::Receiver<()>);

impl Scope {
    pub fn new() -> (watch::Sender<()>, Self) {
        let (owner, closed) = watch::channel(());
        (owner, Self(closed))
    }
}

impl<F: Future<Output = ()> + Send + 'static> Executor<F> for Scope {
    fn execute(&self, future: F) {
        let mut closed = self.0.clone();
        tokio::spawn(async move {
            tokio::select! {
                biased;
                _ = closed.changed() => {},
                _ = future => {},
            }
        });
    }
}
