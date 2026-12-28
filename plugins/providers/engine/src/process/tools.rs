use super::{Client, text};
use crate::{Event, Interaction};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use tokio::sync::oneshot;

pub struct DynamicTool {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
    /// Omit this tool when the adapter advertises an equivalent native tool.
    pub native_capability: &'static str,
}

#[derive(Default)]
pub(super) struct Tools {
    listed: BTreeSet<&'static str>,
    calls: BTreeSet<String>,
    pub(super) pending: Option<Call>,
}

pub(super) struct Call {
    pub(super) request: Value,
    pub(super) reply: oneshot::Receiver<Value>,
    id: String,
}

pub(crate) fn tool_result(result: Result<Value, &str>) -> Value {
    let success = result.is_ok();
    let text = match result {
        Ok(body) => body.to_string(),
        Err(reason) => reason.to_owned(),
    };
    json!({"success":success,"contentItems":[{"type":"inputText","text":text}]})
}

impl crate::Control {
    /// Claim a live request before a side effect. A withdrawal or disconnect
    /// can race delivery of the ToolCall event to the host.
    pub fn run_tool(&self, id: &str, run: impl FnOnce() -> Result<Value, &'static str>) {
        let call = self.pending.lock().expect("pending tool").take_if(|p| {
            p.id == id
                && matches!(p.kind, Interaction::Tool)
                && !p.reply.is_closed()
                && !*self.cancel.borrow()
        });
        if let Some(call) = call {
            let _ = call.reply.send(tool_result(run()));
        }
    }
}

impl Client {
    pub(crate) fn configure_tools(
        &mut self,
        params: &mut Value,
        tools: &[DynamicTool],
        capabilities: Option<&Value>,
    ) {
        let mut definitions = Vec::new();
        for tool in tools {
            if capabilities.is_some_and(|caps| caps[tool.native_capability] == true)
                || !self.tools.listed.insert(tool.name)
            {
                continue;
            }
            let mut definition = json!({
                "name":tool.name, "description":tool.description, "inputSchema":tool.input_schema
            });
            if capabilities.is_some() {
                definition["alwaysListed"] = json!(true);
            } else {
                definition["type"] = json!("function");
                definition["deferLoading"] = json!(false);
            }
            definitions.push(definition);
        }
        let _ = self.control.offered.set(self.tools.listed.clone());
        if !definitions.is_empty() {
            params["dynamicTools"] = Value::Array(definitions);
        }
    }

    pub(crate) fn tool_pending(&self) -> bool {
        self.tools.pending.is_some()
    }

    pub(crate) fn listed_tool(&self, item: &Value) -> bool {
        matches!(
            text(item, "type"),
            Some("dynamicToolCall" | "tool" | "mcpToolCall")
        ) && text(item, "tool").is_some_and(|name| self.tools.listed.contains(name))
    }

    pub(crate) async fn tool_call(
        &mut self,
        request: &Value,
        params: &Value,
        active: bool,
    ) -> Result<()> {
        let name = text(params, "tool").unwrap_or_default();
        let call = text(params, "callId").unwrap_or_default();
        if !active
            || !params["namespace"].is_null()
            || (name == "inf_control"
                && [
                    "parentRef",
                    "parentThreadId",
                    "parentToolUseId",
                    "parent_tool_use_id",
                ]
                .iter()
                .any(|field| !params[field].is_null()))
            || self.listing
            || !(request.is_i64()
                || request.is_u64()
                || request
                    .as_str()
                    .is_some_and(|id| (1..=256).contains(&id.len())))
            || !self.tools.listed.contains(name)
            || self.tool_pending()
            || call.trim().is_empty()
            || call.len() > 256
            || self.tools.calls.len() >= 256
            || !self.tools.calls.insert(call.to_owned())
        {
            return self
                .respond(request, json!({"success":false,"contentItems":[]}))
                .await;
        }
        let (id, reply) = self.pending(Interaction::Tool)?;
        self.tools.pending = Some(Call {
            request: request.clone(),
            reply,
            id: id.clone(),
        });
        self.emit(Event::ToolCall {
            id,
            name: name.into(),
            arguments: params["arguments"].clone(),
        })
        .await
    }

    pub(crate) async fn withdraw_tool(&mut self, request: &Value) -> Result<()> {
        if let Some(call) = self.tools.pending.take_if(|call| call.request == *request) {
            self.control.pending.lock().expect("pending tool").take();
            self.emit(Event::ToolWithdrawn { id: call.id }).await?;
        }
        Ok(())
    }
}
