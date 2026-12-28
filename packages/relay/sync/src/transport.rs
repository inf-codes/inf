use anyhow::{Context, Result, bail, ensure};
use futures_util::{
    SinkExt, Stream, StreamExt,
    stream::{SplitSink, SplitStream},
};
use inf_codes_protocol::{MAX_FRAME, MAX_MESSAGE, PATH, Packet, READY};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    time::timeout,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async_with_config,
    tungstenite::{
        Error as WebSocketError, Message, client::IntoClientRequest, http::HeaderValue,
        protocol::WebSocketConfig,
    },
};
use url::Url;

const IO_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(50);
const CHUNK: usize = 60 * 1024;
const PATTERN: &str = "Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s";

#[derive(Clone)]
pub struct Endpoint {
    url: Url,
    authorization: HeaderValue,
    key: [u8; 32],
}

impl Endpoint {
    pub fn new(url: &str, token: &str, key: &str) -> Result<Self> {
        let url = Url::parse(url)?;
        let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
        ensure!(
            url.scheme() == "wss" || (local && url.scheme() == "ws"),
            "Expected WSS"
        );
        ensure!(
            url.host().is_some()
                && url.path() == PATH
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none(),
            "Invalid relay endpoint"
        );
        ensure!(crate::credentials::valid(token, key), "Invalid relay key");
        let mut secret = [0; 32];
        hex::decode_to_slice(key, &mut secret)?;
        let mut authorization = HeaderValue::from_str(&format!("Bearer {token}"))?;
        authorization.set_sensitive(true);
        Ok(Self {
            url,
            authorization,
            key: secret,
        })
    }

    pub(crate) async fn connect(
        &self,
        initiator: bool,
    ) -> Result<Session<MaybeTlsStream<TcpStream>>> {
        let mut request = self.url.as_str().into_client_request()?;
        request
            .headers_mut()
            .insert("authorization", self.authorization.clone());
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_FRAME))
            .max_frame_size(Some(MAX_FRAME));
        let (mut socket, _) = timeout(
            IO_TIMEOUT,
            connect_async_with_config(request, Some(config), true),
        )
        .await??;
        // A desktop may wait indefinitely for its phone. The relay pings both endpoints.
        ensure!(
            next_data(&mut socket).await? == Message::text(READY),
            "Relay not ready"
        );
        timeout(IO_TIMEOUT, self.handshake(socket, initiator)).await?
    }

    pub(crate) async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        mut socket: WebSocketStream<S>,
        initiator: bool,
    ) -> Result<Session<S>> {
        let builder = snow::Builder::new(PATTERN.parse()?).psk(0, &self.key)?;
        let mut noise = if initiator {
            builder.build_initiator()?
        } else {
            builder.build_responder()?
        };
        let mut buffer = [0; 128];
        while !noise.is_handshake_finished() {
            if noise.is_my_turn() {
                let len = noise.write_message(&[], &mut buffer)?;
                socket.send(Message::binary(buffer[..len].to_vec())).await?;
            } else {
                let Message::Binary(frame) = next_data(&mut socket).await? else {
                    bail!("Expected Noise handshake");
                };
                ensure!(frame.len() <= buffer.len(), "Handshake too large");
                ensure!(
                    noise.read_message(&frame, &mut buffer)? == 0,
                    "Unexpected handshake payload"
                );
            }
        }

        Ok(Session {
            socket,
            noise: noise.into_transport_mode()?,
        })
    }
}

async fn next_data(
    socket: &mut (impl Stream<Item = Result<Message, WebSocketError>> + Unpin),
) -> Result<Message> {
    loop {
        match timeout(READ_TIMEOUT, socket.next())
            .await?
            .context("Relay closed")??
        {
            Message::Ping(_) | Message::Pong(_) => continue,
            Message::Close(_) => bail!("Relay closed"),
            other => return Ok(other),
        }
    }
}

pub(crate) struct Session<S> {
    socket: WebSocketStream<S>,
    noise: snow::TransportState,
}

pub(crate) struct Reader<S> {
    socket: SplitStream<WebSocketStream<S>>,
    noise: Arc<Mutex<snow::TransportState>>,
    // Keep partial packets across select! cancellation when a query completes.
    incoming: Vec<u8>,
}

pub(crate) struct Writer<S> {
    socket: SplitSink<WebSocketStream<S>, Message>,
    noise: Arc<Mutex<snow::TransportState>>,
}

impl<S: AsyncRead + AsyncWrite + Unpin> Session<S> {
    pub(crate) fn split(self) -> (Reader<S>, Writer<S>) {
        let (sink, stream) = self.socket.split();
        // One Noise transport per connection. Only synchronous frame processing
        // takes this lock. The socket must remain readable while a write waits.
        let noise = Arc::new(Mutex::new(self.noise));
        (
            Reader {
                socket: stream,
                noise: noise.clone(),
                incoming: Vec::new(),
            },
            Writer {
                socket: sink,
                noise,
            },
        )
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Writer<S> {
    async fn record(&mut self, plain: &[u8]) -> Result<()> {
        let mut frame = vec![0; plain.len() + 16];
        let len = self
            .noise
            .lock()
            .expect("session")
            .write_message(plain, &mut frame)?;
        frame.truncate(len);
        timeout(IO_TIMEOUT, self.socket.send(Message::binary(frame))).await??;
        Ok(())
    }

    pub(crate) async fn send(&mut self, value: &Packet) -> Result<()> {
        if let Packet::TunnelData { id, bytes } = value {
            ensure!(
                (1..=crate::tunnel::CHUNK).contains(&bytes.len()),
                "Invalid tunnel record"
            );
            let mut plain = Vec::with_capacity(bytes.len() + 9);
            plain.push(2);
            plain.extend_from_slice(&id.to_be_bytes());
            plain.extend_from_slice(bytes);
            return self.record(&plain).await;
        }
        let bytes = serde_json::to_vec(value)?;
        ensure!(bytes.len() <= MAX_MESSAGE, "Message too large");
        let mut chunks = bytes.chunks(CHUNK).peekable();
        while let Some(chunk) = chunks.next() {
            // The final-chunk flag is authenticated along with the payload.
            let mut plain = Vec::with_capacity(chunk.len() + 1);
            plain.push(u8::from(chunks.peek().is_none()));
            plain.extend_from_slice(chunk);
            self.record(&plain).await?;
        }
        Ok(())
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Reader<S> {
    pub(crate) async fn receive(&mut self) -> Result<Packet> {
        loop {
            let Message::Binary(frame) = next_data(&mut self.socket).await? else {
                bail!("Expected binary data");
            };
            let mut plain = vec![0; frame.len()];
            let len = self
                .noise
                .lock()
                .expect("session")
                .read_message(&frame, &mut plain)?;
            ensure!((2..=CHUNK + 1).contains(&len), "Invalid chunk length");
            if plain[0] == 2 {
                ensure!(
                    self.incoming.is_empty() && (10..=crate::tunnel::CHUNK + 9).contains(&len),
                    "Invalid tunnel record"
                );
                let id = u64::from_be_bytes(plain[1..9].try_into()?);
                return Ok(Packet::TunnelData {
                    id,
                    bytes: plain[9..len].to_vec(),
                });
            }
            ensure!(
                self.incoming.len() + len - 1 <= MAX_MESSAGE,
                "Message too large"
            );
            self.incoming.extend_from_slice(&plain[1..len]);
            match plain[0] {
                0 if len == CHUNK + 1 => continue,
                1 => {
                    let value = serde_json::from_slice(&self.incoming)?;
                    self.incoming.clear();
                    return Ok(value);
                }
                _ => bail!("Invalid chunk marker"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn relay_credentials_stay_out_of_urls_and_remote_connections_require_tls() {
        let token = "ab".repeat(32);
        let key = "ef".repeat(32);
        let url = "wss://relay.example.com/v1/state";
        let endpoint = Endpoint::new(url, &token, &key).unwrap();
        assert_eq!(endpoint.url.as_str(), url);
        assert!(endpoint.authorization.is_sensitive());
        assert_eq!(endpoint.key, [0xef; 32]);
        for invalid in [
            url.replace("wss:", "ws:"),
            url.replace("v1/state", "v2/state"),
            url.replace("relay.example", "user@relay.example"),
            format!("{url}?token={token}"),
            format!("{url}#{key}"),
        ] {
            assert!(Endpoint::new(&invalid, &token, &key).is_err());
        }
    }

    #[tokio::test]
    async fn peers_with_different_pairing_keys_cannot_establish_a_session() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
        let phone = Endpoint::new(&url, &"a".repeat(64), &"1".repeat(64)).unwrap();
        let pc = Endpoint::new(&url, &"b".repeat(64), &"2".repeat(64)).unwrap();
        let responder = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(MaybeTlsStream::Plain(stream))
                .await
                .unwrap();
            socket.send(Message::text(READY)).await.unwrap();
            pc.handshake(socket, false).await
        };
        let (client, server) = timeout(Duration::from_secs(3), async {
            tokio::join!(phone.connect(true), responder)
        })
        .await
        .unwrap();
        assert!(client.is_err());
        assert!(server.is_err());
    }
}
