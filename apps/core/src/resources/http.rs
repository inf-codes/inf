//! A worker selects a named, immutable HTTPS request. Never pass reqwest
//! errors, raw response headers or credential-bearing URLs back to the worker.
use super::{Secret, Session, denied, name};
use crate::{Error, Result};
use reqwest::{
    Url,
    blocking::Client,
    header::{AUTHORIZATION, HeaderValue, USER_AGENT},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::Read,
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const REQUEST_LIMIT: usize = 64 * 1024;
const RESPONSE_LIMIT: usize = 512 * 1024;
const TOKEN: &str = "{token}";

pub(crate) type Endpoints = BTreeMap<String, Endpoint>;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Endpoint {
    url: String,
    method: Method,
    #[serde(skip_serializing_if = "Option::is_none")]
    path_secret: Option<Secret>,
    #[serde(skip_serializing_if = "Option::is_none")]
    authorization: Option<Secret>,
    #[serde(skip_serializing_if = "Option::is_none")]
    authorization_scheme: Option<AuthorizationScheme>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user_agent: Option<String>,
}

#[derive(Deserialize, Serialize)]
enum AuthorizationScheme {
    Bearer,
    Bot,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "UPPERCASE")]
enum Method {
    Get,
    Post,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call {
    endpoint: String,
    body: Option<Value>,
}

fn invalid() -> Error {
    Error::new("invalid_manifest", "Invalid HTTPS endpoint declaration")
}

fn failed() -> Error {
    Error::new("http_failed", "HTTPS request failed")
}

fn timeout() -> Error {
    Error::new("http_timeout", "HTTPS deadline exceeded")
}

fn remaining(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .ok_or_else(timeout)
}

impl Endpoint {
    fn binding(&self) -> Option<&Secret> {
        self.path_secret.as_ref().or(self.authorization.as_ref())
    }

    fn host(&self) -> Result<&str> {
        // Require an explicit DNS name and canonical ASCII path. The path
        // placeholder can never change the authority, query, port or method.
        let (host, path) = self
            .url
            .strip_prefix("https://")
            .and_then(|s| s.split_once('/'))
            .ok_or_else(invalid)?;
        let sample = self.url.replace(TOKEN, "token");
        let url = Url::parse(&sample).map_err(|_| invalid())?;
        if self.url.len() > 2048
            || self.path_secret.is_some() && self.authorization.is_some()
            || self.authorization_scheme.is_some() && self.authorization.is_none()
            || self.user_agent.as_ref().is_some_and(|agent| {
                agent.trim().is_empty()
                    || agent.len() > 256
                    || !agent.bytes().all(|c| c.is_ascii_graphic() || c == b' ')
            })
            || path.matches(TOKEN).count() != usize::from(self.path_secret.is_some())
            || !url
                .path()
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/_-.:~".contains(&c))
            || url.as_str() != sample
            || url.query().is_some()
            || url.fragment().is_some()
            || url.domain() != Some(host)
            || host.len() > 253
            || !host.contains('.')
            || host.ends_with(".localhost")
            || host.ends_with(".local")
            || host.split('.').any(|label| {
                label.is_empty()
                    || label.len() > 63
                    || label.starts_with('-')
                    || label.ends_with('-')
                    || !label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
        {
            return Err(invalid());
        }
        Ok(host)
    }
}

pub(crate) fn validate_http(
    endpoints: &Endpoints,
    permissions: &[String],
    can_request: bool,
) -> Result<()> {
    if endpoints.len() > 16 || (!can_request && !endpoints.is_empty()) {
        return Err(invalid());
    }
    for (id, endpoint) in endpoints {
        endpoint.host()?;
        if !name(id) || !permissions.contains(&format!("http.request:{id}")) {
            return Err(denied());
        }
        if let Some(binding) = endpoint.binding()
            && (!name(&binding.set)
                || !name(&binding.key)
                || !permissions.contains(&format!("secrets.use:{}/{}", binding.set, binding.key)))
        {
            return Err(denied());
        }
    }
    if permissions
        .iter()
        .filter_map(|s| s.strip_prefix("http.request:"))
        .any(|id| !endpoints.contains_key(id))
    {
        return Err(invalid());
    }
    Ok(())
}

// Fail closed for special-use addresses including mapped IPv4 and non-global
// IPv6. A mixed public/private DNS answer also rejects the entire request.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_documentation()
                && a != 0
                && a < 224
                && !matches!(
                    (a, b, c),
                    (100, 64..=127, _) | (192, 0, 0) | (192, 88, 99) | (198, 18..=19, _)
                )
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

fn resolve(host: &str, deadline: Instant) -> Result<Vec<SocketAddr>> {
    // OS getaddrinfo may outlive a worker timeout. Bound both the waiting time
    // and the number of outstanding lookups, including abandoned ones.
    static LOOKUPS: AtomicUsize = AtomicUsize::new(0);
    LOOKUPS
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
            (n < 8).then_some(n + 1)
        })
        .map_err(|_| failed())?;
    let (tx, rx) = mpsc::sync_channel(1);
    let host = host.to_owned();
    thread::Builder::new()
        .name("inf-worker-dns".into())
        .spawn(move || {
            let answers = (host.as_str(), 443)
                .to_socket_addrs()
                .map(|addrs| addrs.collect::<Vec<_>>());
            LOOKUPS.fetch_sub(1, Ordering::Relaxed);
            let _ = tx.send(answers);
        })
        .map_err(|_| {
            LOOKUPS.fetch_sub(1, Ordering::Relaxed);
            failed()
        })?;
    let addrs = rx
        .recv_timeout(remaining(deadline)?.min(Duration::from_secs(3)))
        .map_err(|_| timeout())?
        .map_err(|_| failed())?;
    if addrs.is_empty() || addrs.iter().any(|a| !public(a.ip())) {
        return Err(denied());
    }
    Ok(addrs)
}

fn response(status: u16, reader: impl Read, token: Option<&str>) -> Result<Value> {
    if !(200..300).contains(&status) {
        return Err(Error::new(
            "http_status",
            format!("HTTPS endpoint returned {status}"),
        ));
    }
    let mut bytes = Zeroizing::new(Vec::new());
    reader
        .take(RESPONSE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| failed())?;
    if bytes.len() > RESPONSE_LIMIT {
        return Err(Error::new("http_limit", "HTTPS response too large"));
    }
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| failed())?;
    // Reserializing catches escaped JSON keys and strings, including \u escapes.
    if let Some(token) = token {
        let encoded = Zeroizing::new(serde_json::to_string(&body).map_err(|_| failed())?);
        if encoded.contains(token)
            || (token.contains(':')
                && (encoded.contains(&token.replace(':', "%3A"))
                    || encoded.contains(&token.replace(':', "%3a"))))
        {
            return Err(failed());
        }
    }
    Ok(json!({"status":status,"body":body}))
}

fn prepare(
    endpoint: &Endpoint,
    body: Option<Value>,
    token: Option<&str>,
) -> Result<reqwest::blocking::Request> {
    let host = endpoint.host()?;
    let token = token.unwrap_or_default();
    if endpoint.binding().is_some()
        && (token.is_empty()
            || token.len() > 4096
            || !token.bytes().all(|c| {
                c.is_ascii_alphanumeric()
                    || b":_-".contains(&c)
                    || endpoint.authorization.is_some() && b".~+/=".contains(&c)
            }))
    {
        return Err(Error::new("invalid_secret", "Invalid endpoint credential"));
    }
    let url = Url::parse(&endpoint.url.replace(TOKEN, token)).map_err(|_| failed())?;
    if url.domain() != Some(host) {
        return Err(denied());
    }
    let method = match endpoint.method {
        Method::Get if body.is_some() => return Err(Error::invalid("GET does not accept a body")),
        Method::Get => reqwest::Method::GET,
        Method::Post => reqwest::Method::POST,
    };
    let mut request = reqwest::blocking::Request::new(method, url);
    if let Some(body) = body {
        let bytes = serde_json::to_vec(&body).map_err(|_| failed())?;
        if bytes.len() > REQUEST_LIMIT {
            return Err(Error::new("http_limit", "HTTPS request too large"));
        }
        request.headers_mut().insert(
            reqwest::header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        *request.body_mut() = Some(bytes.into());
    }
    if endpoint.authorization.is_some() {
        let scheme = match endpoint.authorization_scheme {
            Some(AuthorizationScheme::Bot) => "Bot",
            _ => "Bearer",
        };
        let mut header =
            HeaderValue::from_str(&format!("{scheme} {token}")).map_err(|_| failed())?;
        header.set_sensitive(true);
        request.headers_mut().insert(AUTHORIZATION, header);
    }
    if let Some(agent) = &endpoint.user_agent {
        request.headers_mut().insert(
            USER_AGENT,
            HeaderValue::from_str(agent).map_err(|_| invalid())?,
        );
    }
    Ok(request)
}

impl Session<'_> {
    pub(crate) fn http(&mut self, endpoints: &Endpoints, params: Value) -> Result<Value> {
        let call: Call = serde_json::from_value(params)
            .map_err(|_| Error::invalid("Expected endpoint and optional JSON body"))?;
        let endpoint = endpoints.get(&call.endpoint).ok_or_else(denied)?;
        if self.http_requests >= 8 {
            return Err(Error::new("http_limit", "Too many HTTPS requests"));
        }
        self.http_requests += 1;
        let timeout_secs = if self.turn_id.is_some() { 90 } else { 10 };
        let deadline = self
            .deadline
            .min(Instant::now() + Duration::from_secs(timeout_secs));
        remaining(deadline)?;
        let secret = endpoint
            .binding()
            .map(|binding| self.resources.secret(binding))
            .transpose()?;
        let token = secret.as_ref().map(|s| s.as_str());
        let mut request = prepare(endpoint, call.body, token)?;
        let host = endpoint.host()?;
        let addresses = resolve(host, deadline)?;
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .resolve_to_addrs(host, &addresses)
            .connect_timeout(Duration::from_secs(4))
            .build()
            .map_err(|_| failed())?;
        *request.timeout_mut() = Some(remaining(deadline)?);
        let reply = client
            .execute(request)
            .map_err(|e| if e.is_timeout() { timeout() } else { failed() })?;
        let result = response(reply.status().as_u16(), reply, token)?;
        remaining(deadline)?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post() -> Value {
        json!({
            "url":"https://api.example.org/bot{token}/getUpdates",
            "method":"POST", "pathSecret":{"set":"bot","key":"token"}
        })
    }

    #[test]
    fn exact_endpoint_and_binding_permissions() {
        let map: Endpoints = serde_json::from_value(json!({"updates":post()})).unwrap();
        let rights = [
            "http.request:updates".into(),
            "secrets.use:bot/token".into(),
        ];
        validate_http(&map, &rights, true).unwrap();
        assert_eq!(serde_json::to_value(&map).unwrap()["updates"], post());
        assert!(validate_http(&map, &rights, false).is_err());
        assert!(validate_http(&map, &rights[..1], true).is_err());
        assert!(validate_http(&map, &rights[1..], true).is_err());
        assert!(validate_http(&Endpoints::new(), &rights, true).is_err());
        for url in [
            "http://api.example.org/{token}",
            "https://{token}.example.org/",
            "https://api.example.org/@{token}/{token}",
            "https://api.example.org/{token}#fragment",
            "https://api.example.org:8443/{token}",
            "https://api.example.org/{token}?query",
            "https://user@api.example.org/{token}",
            "https://api.example.org/../{token}",
            "https://example.local/{token}",
            "https://[::1]/{token}",
            "https://127.0.0.1/{token}",
            "https://api.example.org/token",
            "https://api.example.org/%23/{token}",
        ] {
            let mut item = post();
            item["url"] = json!(url);
            assert!(
                serde_json::from_value::<Endpoint>(item)
                    .unwrap()
                    .host()
                    .is_err(),
                "{url}"
            );
        }
        assert!(
            serde_json::from_value::<Call>(
                json!({"endpoint":"updates","url":"https://elsewhere.test/"})
            )
            .is_err()
        );
        assert!(
            serde_json::from_value::<Call>(json!({"endpoint":"updates","headers":{}})).is_err()
        );
    }

    #[test]
    fn reject_local_and_special_purpose_dns_answers() {
        for ip in [
            "127.0.0.1",
            "10.0.0.2",
            "172.20.1.1",
            "169.254.169.254",
            "100.64.1.1",
            "192.168.10.1",
            "0.1.2.3",
            "224.1.2.3",
            "240.1.2.3",
            "::",
            "::1",
            "fc00::2",
            "fe80::100",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "2002:7f00:1::",
            "64:ff9b::a00:1",
        ] {
            assert!(!public(ip.parse().unwrap()), "{ip}");
        }
        assert!(public("1.1.1.1".parse().unwrap()));
        assert!(public("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn credentials_are_attached_only_to_the_declared_destination() {
        let endpoint = serde_json::from_value(post()).unwrap();
        let request = prepare(&endpoint, Some(json!({"offset":10})), Some("123:dummy")).unwrap();
        assert_eq!(
            request.url().as_str(),
            "https://api.example.org/bot123:dummy/getUpdates"
        );
        assert_eq!(request.method(), reqwest::Method::POST);
        assert!(request.headers().get(AUTHORIZATION).is_none());
        assert!(
            prepare(
                &endpoint,
                Some(json!("x".repeat(REQUEST_LIMIT))),
                Some("dummy")
            )
            .is_err()
        );
        for token in ["", "hi\r\nBAD", "a/b", "a?b", "..", "%2f"] {
            assert!(prepare(&endpoint, None, Some(token)).is_err());
        }
        let bearer=serde_json::from_value(json!({"url":"https://service.example.org/health","method":"GET","authorization":{"set":"bot","key":"token"}})).unwrap();
        let request = prepare(&bearer, None, Some("dummy.token")).unwrap();
        assert_eq!(request.headers()[AUTHORIZATION], "Bearer dummy.token");
        assert!(request.headers()[AUTHORIZATION].is_sensitive());
        assert_eq!(request.url().as_str(), "https://service.example.org/health");
        assert!(prepare(&bearer, Some(json!({})), Some("dummy.token")).is_err());
    }

    #[test]
    fn static_bot_headers_are_sensitive_and_cannot_inject_another_header() {
        let mut bot = json!({
            "url":"https://service.example.org/channel","method":"GET",
            "authorization":{"set":"bot","key":"token"},
            "authorizationScheme":"Bot",
            "userAgent":"Example (https://example.org, 1.0)"
        });
        let endpoint = serde_json::from_value(bot.clone()).unwrap();
        let request = prepare(&endpoint, None, Some("synthetic.credential")).unwrap();
        assert_eq!(request.headers()[AUTHORIZATION], "Bot synthetic.credential");
        assert!(request.headers()[AUTHORIZATION].is_sensitive());
        assert_eq!(
            request.headers()[USER_AGENT],
            "Example (https://example.org, 1.0)"
        );
        bot["userAgent"] = json!("Bot\r\nX-Unwanted: hi");
        assert!(
            serde_json::from_value::<Endpoint>(bot)
                .unwrap()
                .host()
                .is_err()
        );
    }

    #[test]
    fn reject_echoed_secrets_redirects_invalid_and_oversize_responses() {
        let token = Some("123:dummy");
        for raw in [
            r#"{"url":"https://api.example.org/bot123:dummy/getUpdates"}"#,
            r#"{"123:\u0064ummy":1}"#,
            r#"["123%3Adummy"]"#,
            "not json",
            "",
        ] {
            let error = response(200, raw.as_bytes(), token).unwrap_err();
            assert_eq!(error.code, "http_failed");
            assert!(!error.message.contains("dummy"));
        }
        for status in [302, 401, 500] {
            let error = response(status, "123:dummy".as_bytes(), token).unwrap_err();
            assert_eq!(error.code, "http_status");
            assert!(!error.message.contains("dummy"));
        }
        assert_eq!(
            response(200, std::io::repeat(0), token).unwrap_err().code,
            "http_limit"
        );
        assert_eq!(
            response(200, br#"{"ok":true}"#.as_slice(), token).unwrap(),
            json!({"status":200,"body":{"ok":true}})
        );
    }
}
