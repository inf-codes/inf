//! One disposable application byte stream per authenticated phone link.
//! HTTP/2 multiplexes requests inside it. The relay sees only Noise records.
use crate::{ActionError, Host};
use anyhow::{Result, ensure};
use futures_util::future::BoxFuture;
use inf_codes_protocol::Packet;
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, duplex},
    sync::{mpsc, oneshot},
    task::JoinSet,
    time::timeout,
};

pub(super) const CHUNK: usize = 16 * 1024;
const INCOMING_RECORDS: usize = 64;
pub(super) type Service =
    Arc<dyn Fn(Arc<Host>, String, DuplexStream) -> BoxFuture<'static, ()> + Send + Sync>;

pub(super) struct Open {
    pub plugin: String,
    pub grant: String,
    pub reply: oneshot::Sender<Result<DuplexStream, ActionError>>,
}

pub(super) struct Tunnel {
    id: u64,
    task: JoinSet<()>,
    incoming: Option<(mpsc::Sender<Vec<u8>>, oneshot::Sender<()>)>,
    outgoing: mpsc::Sender<Packet>,
}

impl Tunnel {
    pub fn new(outgoing: mpsc::Sender<Packet>) -> Self {
        Self {
            id: 0,
            task: JoinSet::new(),
            incoming: None,
            outgoing,
        }
    }

    pub fn connect(&mut self, open: Open) {
        if open.reply.is_closed() {
            return;
        }
        let id = self.id + 1;
        let (client, io) = duplex(CHUNK * 2);
        let packet = Packet::TunnelOpen {
            id,
            plugin: open.plugin,
            grant: open.grant,
        };
        if open.reply.send(Ok(client)).is_ok() {
            self.start(id, io, Some(packet), std::future::pending());
        }
    }

    pub fn accept(
        &mut self,
        host: &Arc<Host>,
        id: u64,
        plugin: String,
        grant: String,
    ) -> Result<()> {
        ensure!(
            host.phone_id().is_some() && id > self.id,
            "Unexpected tunnel"
        );
        ensure!(plugin.len() <= 96 && grant.len() <= 128, "Invalid tunnel");
        let (service, io) = duplex(CHUNK * 2);
        let handler = host.tunnels.get(plugin.as_str()).cloned();
        let host = host.clone();
        self.start(id, io, None, async move {
            if let Some(serve) = handler {
                serve(host, grant, service).await;
            }
        });
        Ok(())
    }

    fn start(
        &mut self,
        id: u64,
        io: DuplexStream,
        open: Option<Packet>,
        service: impl Future<Output = ()> + Send + 'static,
    ) {
        self.close(self.id);
        while self.task.try_join_next().is_some() {}
        self.id = id;
        // An unread tunnel must never wedge control traffic. HTTP/2 has a
        // smaller connection window. Excess records close only this stream.
        let (incoming, mut queue) = mpsc::channel::<Vec<u8>>(INCOMING_RECORDS);
        let (stop, closed) = oneshot::channel();
        self.incoming = Some((incoming, stop));
        let out = self.outgoing.clone();
        self.task.spawn(async move {
            if let Some(packet) = open
                && out.send(packet).await.is_err()
            {
                return;
            }
            let (mut reader, mut writer) = tokio::io::split(io);
            let upload = async {
                let mut buffer = vec![0; CHUNK];
                while let Ok(n) = reader.read(&mut buffer).await {
                    if n == 0
                        || out
                            .send(Packet::TunnelData {
                                id,
                                bytes: buffer[..n].to_vec(),
                            })
                            .await
                            .is_err()
                    {
                        break;
                    }
                }
            };
            let download = async {
                while let Some(bytes) = queue.recv().await {
                    if !matches!(
                        timeout(Duration::from_secs(10), writer.write_all(&bytes)).await,
                        Ok(Ok(()))
                    ) {
                        break;
                    }
                }
            };
            tokio::select! {
                _ = closed => {},
                _ = upload => {},
                _ = download => {},
                _ = service => {},
            }
            let _ = out.send(Packet::TunnelClose { id }).await;
        });
    }

    pub fn receive(&mut self, id: u64, data: Vec<u8>) {
        // A close and the last bytes from the other direction may cross.
        if id == self.id
            && let Some((tx, _)) = &self.incoming
            && tx.try_send(data).is_err()
        {
            // Cancel a blocked write immediately, even when the receive queue
            // is full. The pump sends a close on its own bounded lane.
            self.incoming = None;
        }
    }

    pub fn close(&mut self, id: u64) {
        if id == self.id {
            self.incoming = None;
            self.task.abort_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn overflow_stops_one_generation_without_blocking_the_reader() {
        let (out, mut messages) = mpsc::channel(2);
        let mut tunnel = Tunnel::new(out);
        let (reply, result) = oneshot::channel();
        tunnel.connect(Open {
            plugin: "browser".into(),
            grant: "test".into(),
            reply,
        });
        // Fill the queue before yielding to the pump. The next record must
        // signal cancellation immediately, without awaiting the writer.
        for _ in 0..INCOMING_RECORDS {
            tunnel.receive(1, vec![1; CHUNK]);
        }
        assert!(tunnel.incoming.is_some());
        tunnel.receive(1, vec![2]);
        assert!(tunnel.incoming.is_none());
        let mut io = result.await.unwrap().unwrap();
        timeout(Duration::from_secs(2), async {
            assert!(matches!(
                messages.recv().await,
                Some(Packet::TunnelOpen { id: 1, .. })
            ));
            assert!(matches!(
                messages.recv().await,
                Some(Packet::TunnelClose { id: 1 })
            ));
            let mut first = Vec::new();
            io.read_to_end(&mut first).await.unwrap();
            assert!(first.len() <= CHUNK * 2);
        })
        .await
        .unwrap();
    }
}
