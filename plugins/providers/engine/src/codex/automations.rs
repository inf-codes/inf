//! Codex exposes the hosted scheduler through Apps, independently of its
//! local automation feature. Filter at the app tool policy boundary so both
//! direct dispatch and deferred discovery see the same effective tools.
use super::{Client, Result, Value, ensure, json, rpc};
use std::{collections::BTreeSet, time::Duration};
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

type Ids = BTreeSet<String>;

async fn installed(client: &mut Client, params: Value) -> Result<(Ids, bool)> {
    let result = rpc(client, "app/installed", params).await?;
    let apps = result["apps"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))?;
    let mut ids = Ids::new();
    let mut incomplete = apps.is_empty();
    for app in apps {
        let Some(name) = app["runtimeName"].as_str().filter(|s| !s.is_empty()) else {
            incomplete = true;
            continue;
        };
        if name.eq_ignore_ascii_case("automations") {
            ids.insert(app_id(app["id"].as_str().unwrap_or_default())?);
        }
    }
    Ok((ids, incomplete))
}

fn scheduler(name: &str, tool: &Value) -> Result<Option<String>> {
    let meta = &tool["_meta"];
    let app = meta["connector_name"]
        .as_str()
        .or_else(|| meta["connectorName"].as_str());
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
    app_id(id).map(Some)
}

async fn discover(client: &mut Client, thread: Option<&str>) -> Result<Ids> {
    let mut params = json!({"serverName":"codex_apps","detail":"toolsAndAuthOnly","limit":100});
    if let Some(thread) = thread {
        params["threadId"] = json!(thread);
    }
    let mut ids = Ids::new();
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
                if let Some(id) = scheduler(tool["name"].as_str().unwrap_or(key), tool)? {
                    ids.insert(id);
                }
            }
        }
        if page["nextCursor"].is_null() {
            return Ok(ids);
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
fn methods(id: &str) -> Value {
    let mut rules = json!({});
    for method in ["create", "update"] {
        for prefix in ["", "_", "automations_", "automations.", "automations/"] {
            rules[format!("{prefix}{method}")] = json!({"enabled":false});
        }
        for separator in ['_', '.', '/'] {
            rules[format!("{id}{separator}{method}")] = json!({"enabled":false});
        }
    }
    rules
}

pub(super) struct Policy {
    ids: Ids,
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
        let (mut ids, incomplete) = installed(client, json!({})).await?;
        if incomplete {
            if catalog == Catalog::Scoped {
                ids.extend(discover(client, None).await?);
            } else {
                ids.extend(installed(client, json!({"forceRefresh":true})).await?.0);
            }
        }
        for id in &ids {
            // Adding a per-tool key implicitly enables an app with no explicit
            // section. Preserve disabled apps, including the user's default.
            if apps[id]["enabled"] == false || (apps[id].is_null() && default_off) {
                continue;
            }
            params["config"][format!("apps.{id}.tools")] = methods(id);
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
            let (mut ids, incomplete) = installed(client, json!({"threadId":thread})).await?;
            if incomplete && self.catalog == Catalog::Scoped {
                ids.extend(discover(client, Some(thread)).await?);
            }
            ensure!(ids.is_subset(&self.ids), UNAVAILABLE);
            Ok(())
        })
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| anyhow::anyhow!(UNAVAILABLE))
    }
}
