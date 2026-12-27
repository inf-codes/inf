use super::{
    ID,
    model::{Kind, Notice},
    now,
    subscriptions::{self, Device},
};
use crate::{plugins, storage::Store};
use anyhow::{Result, ensure};
use inf_codes_sync::Host;
use rusqlite::params;
use serde_json::{Value, json};
use std::{sync::Mutex, time::Duration};
use url::Url;

const EXPO: &str = "https://exp.host/--/api/v2/push/send";
const RECEIPT_DELAY: i64 = 15 * 60 * 1000;
const RECEIPT_EXPIRY: i64 = 24 * 60 * 60 * 1000;

pub(super) struct Gateway {
    url: Url,
    access: Option<String>,
    last: Mutex<Value>,
    slots: tokio::sync::Semaphore,
}

impl Gateway {
    pub(super) fn new() -> Result<Self> {
        let custom = std::env::var("INF_CODES_EXPO_PUSH_URL")
            .ok()
            .filter(|v| !v.is_empty());
        let url = Url::parse(custom.as_deref().unwrap_or(EXPO))?;
        ensure!(
            url.scheme() == "https"
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path().ends_with("/send"),
            "Invalid Expo push endpoint"
        );
        // Never forward the official service's credentials to a custom relay.
        let access = if url.as_str() == EXPO {
            std::env::var("INF_CODES_EXPO_ACCESS_TOKEN")
                .ok()
                .filter(|v| !v.is_empty())
        } else {
            None
        };
        Ok(Self {
            url,
            access,
            last: Mutex::new(json!({"status":"never"})),
            slots: tokio::sync::Semaphore::new(4),
        })
    }

    pub(super) fn status(&self) -> Value {
        self.last.lock().expect("push result").clone()
    }

    async fn post(&self, url: Url, payload: &Value) -> Result<Value> {
        #[expect(deprecated, reason = "Use the same rustls provider as the relay")]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .https_only(!cfg!(test))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(10))
            .build()?;
        let mut request = client
            .post(url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(serde_json::to_vec(payload)?);
        if let Some(token) = &self.access {
            request = request.bearer_auth(token);
        }
        let mut response = request.send().await?;
        ensure!(response.status() == reqwest::StatusCode::OK);
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(bytes.len() + chunk.len() <= 256 * 1024);
            bytes.extend_from_slice(&chunk);
        }
        let mut result: Value = serde_json::from_slice(&bytes)?;
        Ok(result["data"].take())
    }

    pub(super) async fn send(
        &self,
        store: &Store,
        node: &str,
        notice: &Notice,
        phone: Option<&str>,
        dismiss: bool,
        allowed: impl FnOnce() -> bool,
    ) -> usize {
        // Keep a burst of simultaneous completions queued. Revalidate after
        // waiting so a read, revoked permission or disabled plugin wins.
        let Ok(Ok(_slot)) =
            tokio::time::timeout(Duration::from_secs(15), self.slots.acquire()).await
        else {
            return 0;
        };
        if !allowed() {
            return 0;
        }
        let devices = if dismiss {
            subscriptions::take_banners(store, &notice.id).ok()
        } else {
            subscriptions::recipients(store, phone).ok()
        };
        let Some(devices) = devices else {
            return 0;
        };
        if devices.is_empty() {
            return 0;
        }
        let messages: Vec<_> = devices
            .iter()
            .map(|device| message(node, notice, device, dismiss))
            .collect();
        let result = self.post(self.url.clone(), &Value::Array(messages)).await;
        let sent = result
            .ok()
            .and_then(|data| {
                let tickets = data.as_array().filter(|rows| rows.len() == devices.len())?;
                let banner = (!dismiss && notice.chat_id.is_some()).then_some(notice.id.as_str());
                record(store, &devices, tickets, now(), banner).ok()
            })
            .unwrap_or(0);
        if !dismiss {
            *self.last.lock().expect("push result") = json!({
                "status": if sent>0 {"sent"} else {"failed"},
                "sentCount":sent,"failedCount":devices.len()-sent,"at":now()
            });
        }
        sent
    }

    // Receipts may be the only indication of an invalid token on Android.
    // Missing receipts and transient network failures stay queued for the next sweep.
    pub(super) async fn receipts(&self, store: &Store, host: &Host, at: i64) -> Result<()> {
        if plugins::enabled(host, ID).is_err() {
            return Ok(());
        }
        let due: Vec<String> = store.with_connection(|db| {
            db.execute(
                "DELETE FROM push_banners WHERE sent < ?1",
                [at - RECEIPT_EXPIRY],
            )?;
            db.execute(
                "DELETE FROM push_receipts WHERE sent < ?1",
                [at - RECEIPT_EXPIRY],
            )?;
            db.prepare("SELECT ticket FROM push_receipts WHERE sent<=?1 ORDER BY sent LIMIT 300")?
                .query_map([at - RECEIPT_DELAY], |row| row.get(0))?
                .collect()
        })?;
        if due.is_empty() {
            return Ok(());
        }
        let data = self
            .post(self.url.join("getReceipts")?, &json!({"ids":due}))
            .await?;
        store.with_connection(|db| {
            let tx = db.unchecked_transaction()?;
            for ticket in due {
                let item = &data[&ticket];
                if !matches!(item["status"].as_str(), Some("ok" | "error")) {
                    continue;
                }
                if expired(item) {
                    tx.execute(
                        "DELETE FROM push_devices WHERE (id,generation) IN
                        (SELECT device,generation FROM push_receipts WHERE ticket=?1)",
                        [&ticket],
                    )?;
                }
                tx.execute("DELETE FROM push_receipts WHERE ticket=?1", [&ticket])?;
            }
            tx.commit()
        })?;
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn mock(&mut self, url: Url) {
        assert_eq!(url.host_str(), Some("127.0.0.1"));
        self.url = url;
        self.access = None;
    }
}

fn expired(item: &Value) -> bool {
    item["status"] == "error" && item["details"]["error"] == "DeviceNotRegistered"
}

fn record(
    store: &Store,
    devices: &[Device],
    tickets: &[Value],
    at: i64,
    banner: Option<&str>,
) -> rusqlite::Result<usize> {
    store.with_connection(|db| {
        let tx = db.unchecked_transaction()?;
        let mut sent = 0;
        for (device, ticket) in devices.iter().zip(tickets) {
            if expired(ticket) {
                tx.execute(
                    "DELETE FROM push_devices WHERE id=?1 AND generation=?2",
                    params![device.id, device.generation],
                )?;
            } else if ticket["status"] == "ok"
                && let Some(id) = ticket["id"].as_str()
                && (1..=256).contains(&id.len())
            {
                tx.execute(
                    "INSERT OR IGNORE INTO push_receipts(ticket,device,generation,sent)
                    SELECT ?1,id,generation,?4 FROM push_devices WHERE id=?2 AND generation=?3",
                    params![id, device.id, device.generation, at],
                )?;
                if let Some(notice) = banner {
                    tx.execute(
                        "INSERT OR IGNORE INTO push_banners(notice, device, generation, sent)
                         SELECT ?1, id, generation, ?4 FROM push_devices
                         WHERE id = ?2 AND generation = ?3",
                        params![notice, device.id, device.generation, at],
                    )?;
                }
                sent += 1;
            }
        }
        tx.commit()?;
        Ok(sent)
    })
}

fn message(node: &str, notice: &Notice, device: &Device, dismiss: bool) -> Value {
    let data = json!({
        "type":if dismiss {"inf.codes.dismiss"} else {"inf.codes.notification"},
        "id":notice.id, "nodeId":node, "chatId":notice.chat_id, "subscriptionId":device.id
    });
    if dismiss {
        return json!({"to":device.token, "data":data, "_contentAvailable":true, "ttl":3600});
    }
    let ru = device.locale == "ru";
    let body = match notice.kind {
        Kind::Finished => {
            if ru {
                "Ответ готов"
            } else {
                "Your reply is ready"
            }
        }
        Kind::Error => {
            if ru {
                "Агент остановился из-за ошибки"
            } else {
                "The agent stopped with an error"
            }
        }
        Kind::Question => {
            if ru {
                "Агент задал вопрос"
            } else {
                "The agent has a question"
            }
        }
        Kind::Permission => {
            if ru {
                "Агент запрашивает разрешение"
            } else {
                "Approval needed"
            }
        }
        Kind::Secret => {
            if ru {
                "Агент запросил секреты"
            } else {
                "The agent requested credentials"
            }
        }
        Kind::Test => {
            if ru {
                "Уведомления работают"
            } else {
                "Notifications are working"
            }
        }
        Kind::Custom => notice.body.as_deref().unwrap_or_default(),
    };
    json!({
        "to":device.token,"title":notice.title.as_deref().unwrap_or("inf.codes"),"body":body,
        "sound":"default","channelId":"chats","priority":"high","ttl":3600,"data":data
    })
}
