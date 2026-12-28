//! Codex exposes the hosted scheduler through Apps, independently of its
//! local automation feature. Filter at the app tool policy boundary so both
//! direct dispatch and deferred discovery see the same effective tools.
use super::{Client, Result, Value, ensure, json, rpc};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};
use tokio::time::timeout;

const UNAVAILABLE: &str = "codex_tools_unavailable";
const BUDGET: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Catalog {
    Legacy,
    Installed,
    Scoped,
}

// Older app-servers silently ignore serverName and would start unrelated MCP
// servers. Never enumerate those as a side effect of sending a chat message.
pub(super) fn catalog(agent: &str) -> Catalog {
    let Some((_, version)) = agent.split_once('/') else {
        return Catalog::Legacy;
    };
    let mut parts = version.split('.');
    let mut number = || parts.next()?.parse::<u32>().ok();
    match (number(), number()) {
        (Some(1..), _) | (Some(0), Some(159..)) => Catalog::Scoped,
        (Some(0), Some(158)) => Catalog::Installed,
        _ => Catalog::Legacy,
    }
}

fn app_id(id: &str) -> Result<String> {
    // This becomes one segment of a dotted TOML key. Never accept a config
    // path, the global default, or an identifier guessed from a display name.
    ensure!(
        (1..=128).contains(&id.len())
            && !matches!(id, "_default" | "__proto__" | "constructor" | "prototype")
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
        UNAVAILABLE
    );
    Ok(id.to_owned())
}

#[derive(Clone, Copy, PartialEq)]
enum Scope {
    Scheduler,
    Prefixed,
}

type Apps = BTreeMap<String, Scope>;

// A raw tool can lack a name even when the Apps snapshot identifies its owner.
fn record(ids: &mut Apps, id: String, scope: Scope) {
    if ids.get(&id) != Some(&Scope::Scheduler) {
        ids.insert(id, scope);
    }
}

async fn installed(
    client: &mut Client,
    params: Value,
    catalog: Catalog,
    ids: &mut Apps,
) -> Result<bool> {
    let result = rpc(client, "app/installed", params).await?;
    let apps = result["apps"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))?;
    let mut incomplete = apps.is_empty();
    for app in apps {
        let scope = match app["runtimeName"].as_str().unwrap_or_default().trim() {
            name if name.eq_ignore_ascii_case("automations") => Scope::Scheduler,
            // Without a runtime name 0.158 publishes the raw methods in
            // an opaque namespace. Never hide unqualified create/update
            // on an unidentified app, or query unrelated MCP servers.
            "" if catalog == Catalog::Installed => Scope::Prefixed,
            "" => {
                incomplete = true;
                continue;
            }
            _ => continue,
        };
        record(ids, app_id(app["id"].as_str().unwrap_or_default())?, scope);
    }
    Ok(incomplete)
}

fn scheduler(name: &str, tool: &Value) -> Result<Option<(String, Scope)>> {
    let meta = &tool["_meta"];
    let app = ["connector_name", "connectorName"]
        .into_iter()
        .filter_map(|key| meta[key].as_str().map(str::trim))
        .find(|name| !name.is_empty());
    if app.is_some_and(|s| !s.eq_ignore_ascii_case("automations")) {
        return Ok(None);
    }
    let id = meta["connector_id"]
        .as_str()
        .or_else(|| meta["connectorId"].as_str())
        .unwrap_or_default();
    let Some(prefix) = ["create", "update", "peek"]
        .into_iter()
        .find_map(|method| name.strip_suffix(method))
    else {
        return Ok(None);
    };
    let base = prefix.strip_suffix(['_', '.', '/']);
    if base != Some("automations")
        && !(app.is_some() && (matches!(prefix, "" | "_") || base == Some(id)))
    {
        return Ok(None);
    }
    let scope = if app.is_some() {
        Scope::Scheduler
    } else {
        Scope::Prefixed
    };
    Ok(Some((app_id(id)?, scope)))
}

async fn discover(client: &mut Client, thread: Option<&str>, ids: &mut Apps) -> Result<()> {
    let mut params = json!({"serverName":"codex_apps","detail":"toolsAndAuthOnly","limit":100});
    if let Some(thread) = thread {
        params["threadId"] = json!(thread);
    }
    let mut cursors = BTreeSet::new();
    loop {
        let page = rpc(client, "mcpServerStatus/list", params.clone()).await?;
        let rows = page["data"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))?;
        for row in rows.iter().filter(|row| row["name"] == "codex_apps") {
            ensure!(row["toolsError"].is_null(), UNAVAILABLE);
            let tools = row["tools"]
                .as_object()
                .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))?;
            for (key, tool) in tools {
                if let Some((id, scope)) = scheduler(tool["name"].as_str().unwrap_or(key), tool)? {
                    record(ids, id, scope);
                }
            }
        }
        if page["nextCursor"].is_null() {
            return Ok(());
        }
        let next = page["nextCursor"].as_str().unwrap_or_default();
        ensure!(
            (1..=4096).contains(&next.len())
                && cursors.len() < 7
                && cursors.insert(next.to_owned()),
            UNAVAILABLE
        );
        params["cursor"] = json!(next);
    }
}

// Codex normalizes multiple MCP spellings to the same model-facing name.
// The policy needs raw method keys, including dots inside a literal key.
fn methods(id: &str, scope: Scope) -> Value {
    let mut rules = json!({});
    for method in ["create", "update"] {
        for prefix in ["automations_", "automations.", "automations/"] {
            rules[format!("{prefix}{method}")] = json!({"enabled":false});
        }
        if scope == Scope::Prefixed {
            continue;
        }
        rules[method] = json!({"enabled":false});
        rules[format!("_{method}")] = json!({"enabled":false});
        for separator in ['_', '.', '/'] {
            rules[format!("{id}{separator}{method}")] = json!({"enabled":false});
        }
    }
    rules
}

pub(super) struct Policy {
    ids: Apps,
    catalog: Catalog,
}

pub(super) async fn configure(
    client: &mut Client,
    params: &mut Value,
    catalog: Catalog,
) -> Result<Option<Policy>> {
    params["config"] = json!({"features.in_app_local_automation":false});
    if catalog == Catalog::Legacy {
        return Ok(None);
    }
    timeout(BUDGET, async {
        let read = json!({"cwd":client.cwd,"includeLayers":false,"excludeOrigins":true});
        let settings = rpc(client, "config/read", read).await?;
        let config = &settings["config"];
        ensure!(config.is_object(), UNAVAILABLE);
        let apps = &config["apps"];
        let default_off = apps["_default"]["enabled"] == false;
        if config["features"]["apps"] == false
            || config["mcp_servers"]["codex_apps"]["enabled"] == false
            || (default_off
                && !apps.as_object().is_some_and(|map| {
                    map.iter()
                        .any(|(key, app)| key != "_default" && app["enabled"] != false)
                }))
        {
            return Ok(None);
        }
        // Reuse the committed Apps snapshot on warm starts. Cold discovery
        // is scoped to Apps even on versions without MCP server selection.
        let mut ids = Apps::new();
        if installed(client, json!({}), catalog, &mut ids).await? {
            if catalog == Catalog::Scoped {
                discover(client, None, &mut ids).await?;
            } else {
                installed(client, json!({"forceRefresh":true}), catalog, &mut ids).await?;
            }
        }
        for (id, scope) in &ids {
            // Adding a per-tool key implicitly enables an app with no explicit
            // section. Preserve disabled apps, including the user's default.
            if apps[id]["enabled"] == false || (apps[id].is_null() && default_off) {
                continue;
            }
            params["config"][format!("apps.{id}.tools")] = methods(id, *scope);
        }
        Ok(Some(Policy { ids, catalog }))
    })
    .await
    .ok()
    .and_then(Result::ok)
    .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))
}

impl Policy {
    pub(super) async fn verify(self, client: &mut Client, thread: &str) -> Result<()> {
        // The thread can see a different connector after a delayed refresh.
        // Config is fixed now. Stop before turn/start and never replay input.
        timeout(BUDGET, async {
            let mut ids = Apps::new();
            let incomplete =
                installed(client, json!({"threadId":thread}), self.catalog, &mut ids).await?;
            if incomplete && self.catalog == Catalog::Scoped {
                discover(client, Some(thread), &mut ids).await?;
            }
            for (id, scope) in ids {
                ensure!(
                    self.ids
                        .get(&id)
                        .is_some_and(|prior| *prior == Scope::Scheduler || *prior == scope),
                    UNAVAILABLE
                );
            }
            Ok(())
        })
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))
    }
}
