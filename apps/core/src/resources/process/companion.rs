//! A packaged handler can return once, or prompt a local user and finish later.
//! Only the signed helper can produce a private result for the vault. QuickJS
//! sees the public result and the new revision, never the secret value.
use super::{
    BTreeMap, Command, Duration, Error, Instant, ProcessDeadline, Result, Running, Session, Stdio,
    Value, denied, json,
};
use crate::resources::{Secret, bundled_helper};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use zeroize::Zeroizing;

const INTERACTION: Duration = Duration::from_secs(15 * 60);
const MAX_RESPONSE: usize = 512 * 1024 + 1;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call {
    input: Value,
    secret: Option<Binding>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    set: String,
    key: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Frame<'a> {
    plugin: &'a str,
    method: &'a str,
    turn_id: Option<&'a str>,
    interactive: bool,
    input: Value,
    secret: Option<BoundSecret<'a>>,
}

#[derive(Serialize)]
struct BoundSecret<'a> {
    set: &'a str,
    key: &'a str,
    value: Option<&'a str>,
}

struct Waiting {
    activation: String,
    method: String,
    secret: Option<Binding>,
    process: Running,
}

#[derive(Default)]
pub(super) struct Interactions(Mutex<BTreeMap<String, Waiting>>);

impl Interactions {
    pub(super) fn reap(&self, now: Instant) {
        self.0
            .lock()
            .unwrap()
            .retain(|_, item| now < item.process.deadline.at);
    }

    pub(super) fn discard(&self, plugin: &str) {
        self.0.lock().unwrap().remove(plugin);
    }
}

fn invalid_reply() -> Error {
    Error::new("companion_response", "Invalid companion response")
}

fn reject_echo(reply: &Value, value: &str) -> Result<()> {
    let encoded = Zeroizing::new(serde_json::to_string(reply)?);
    let quoted = Zeroizing::new(serde_json::to_string(value)?);
    if encoded.contains(value) || encoded.contains(&quoted[1..quoted.len() - 1]) {
        return Err(invalid_reply());
    }
    Ok(())
}

impl Session<'_> {
    fn can_store(&self, binding: &Binding) -> bool {
        self.permissions
            .contains(&format!("companion.store:{}/{}", binding.set, binding.key))
    }

    fn companion_secret(
        &self,
        binding: &Binding,
        interactive: bool,
    ) -> Result<Option<Zeroizing<String>>> {
        let Binding { set, key, revision } = binding;
        if *revision < 0
            || !self
                .permissions
                .contains(&format!("secrets.use:{set}/{key}"))
            || (interactive && !self.can_store(binding))
        {
            return Err(denied());
        }
        self.resources.with_vault(|vault| {
            let state = vault.manage(
                "secrets.status",
                json!({
                    "set":set, "key":key, "expectedRevision":revision
                }),
            )?;
            // An interactive replacement doesn't receive the old credential.
            if interactive || (*revision == 0 && state["configured"] == false) {
                return Ok(None);
            }
            vault
                .secret(&Secret {
                    set: set.clone(),
                    key: key.clone(),
                })
                .map(Some)
        })
    }

    fn finish_companion(
        &self,
        mut child: Running,
        activation: &str,
        binding: Option<Binding>,
        old: Option<&str>,
    ) -> Result<Value> {
        let status = child.collect_output(self.core, self.turn_id, MAX_RESPONSE);
        let output = Zeroizing::new(std::mem::take(&mut child.buffer));
        if !status?.success() {
            return Err(invalid_reply());
        }
        let mut reply: Value = serde_json::from_slice(&output).map_err(|_| invalid_reply())?;
        let fields = reply.as_object_mut().ok_or_else(invalid_reply)?;
        let replacement = fields.remove("$secret");
        if fields.contains_key("secretRevision") {
            return Err(invalid_reply());
        }
        if let Some(value) = old {
            reject_echo(&reply, value)?;
        }
        if let Some(value) = replacement {
            let Value::String(value) = value else {
                return Err(invalid_reply());
            };
            let value = Zeroizing::new(value);
            let target = binding.filter(|b| self.can_store(b)).ok_or_else(denied)?;
            reject_echo(&reply, &value)?;
            let db = self.core.0.db.read()?;
            self.core.require_enabled(&db, self.plugin)?;
            if self
                .core
                .0
                .plugins
                .get(self.plugin)
                .is_none_or(|p| p.session_id() != activation)
            {
                return Err(denied());
            }
            let saved = self.resources.manage(
                "secrets.set",
                json!({
                    "set":target.set,"key":target.key,"expectedRevision":target.revision,
                    "value":value.as_str()
                }),
            )?;
            reply["secretRevision"] = saved["revision"].clone();
        }
        Ok(reply)
    }

    fn resume_companion(
        &self,
        method: &str,
        activation: &str,
        op: &str,
        params: Value,
    ) -> Result<Value> {
        let Ticket { id } = serde_json::from_value(params).map_err(|_| denied())?;
        let mut handles = self.resources.idle.interactions.0.lock().unwrap();
        let entry = handles
            .get_mut(self.plugin)
            .filter(|entry| {
                entry.activation == activation && entry.method == method && entry.process.id == id
            })
            .ok_or_else(denied)?;
        if op == "companion.cancel" {
            handles.remove(self.plugin);
            return Ok(Value::Null);
        }
        let child = &mut entry.process;
        child.deadline.check(Instant::now())?;
        if child.child.try_wait()?.is_none() {
            // Drain the nonblocking pipe in case a large reply is still being written.
            #[cfg(unix)]
            if child.pump()? && child.buffer.len() > MAX_RESPONSE {
                handles.remove(self.plugin);
                return Err(invalid_reply());
            }
            return Ok(json!({"pending":true}));
        }
        let item = handles.remove(self.plugin).unwrap();
        drop(handles);
        let value = self.finish_companion(item.process, activation, item.secret, None)?;
        Ok(json!({"pending":false,"value":value}))
    }

    pub(crate) fn companion(
        &mut self,
        method: &str,
        activation: &str,
        op: &str,
        params: Value,
    ) -> Result<Value> {
        if self.companion_requests >= 8 || self.process.is_some() {
            return Err(denied());
        }
        self.companion_requests += 1;
        let interactive = match op {
            "companion.request" => false,
            "companion.start" => true,
            "companion.poll" | "companion.cancel" => {
                return self.resume_companion(method, activation, op, params);
            }
            _ => return Err(denied()),
        };
        let Call { input, secret } = serde_json::from_value(params).map_err(|_| denied())?;
        if !input.is_object() {
            return Err(denied());
        }
        let credential = secret
            .as_ref()
            .map(|s| self.companion_secret(s, interactive))
            .transpose()?
            .flatten();
        let value = credential.as_deref().map(String::as_str);
        let mut data = Zeroizing::new(serde_json::to_vec(&Frame {
            plugin: self.plugin,
            method,
            turn_id: self.turn_id,
            interactive,
            input,
            secret: secret.as_ref().map(|s| BoundSecret {
                set: &s.set,
                key: &s.key,
                value,
            }),
        })?);
        if data.len() > 96 * 1024 {
            return Err(Error::invalid("Companion request too large"));
        }
        let program = bundled_helper()
            .ok_or_else(|| Error::new("companion_missing", "Bundled helper unavailable"))?;
        let mut command = Command::new(&program);
        command
            .arg("plugin")
            .env_clear()
            .current_dir(program.parent().ok_or_else(denied)?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for key in ["HOME", "USERPROFILE", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        #[cfg(target_os = "linux")]
        if interactive {
            command.env("PATH", "/usr/bin:/bin");
            for key in [
                "DISPLAY",
                "WAYLAND_DISPLAY",
                "XAUTHORITY",
                "XDG_RUNTIME_DIR",
                "DBUS_SESSION_BUS_ADDRESS",
            ] {
                if let Some(value) = std::env::var_os(key) {
                    command.env(key, value);
                }
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = self.start_process(command, Duration::from_secs(90), None, false, true)?;
        child.write_frame(self.core, self.turn_id, &mut data)?;
        drop(data);
        drop(child.child.stdin.take());
        if !interactive {
            return self.finish_companion(child, activation, secret, value);
        }
        // The first frame contains only presentation data. Polling, saving and
        // cancellation are scoped to this activation, method and random ticket.
        let first = child.read(self.core, None, false, None)?;
        if !first["prompt"].is_object()
            || first.as_object().is_none_or(|m| m.len() != 1)
            || first.to_string().len() > 8192
        {
            return Err(invalid_reply());
        }
        let result = json!({"id":child.id, "prompt":first["prompt"]});
        let now = Instant::now();
        child.deadline = ProcessDeadline::new(now, now + INTERACTION, INTERACTION);
        let mut handles = self.resources.idle.interactions.0.lock().unwrap();
        if handles.len() >= 4 && !handles.contains_key(self.plugin) {
            return Err(denied());
        }
        handles.insert(
            self.plugin.to_owned(),
            Waiting {
                activation: activation.to_owned(),
                method: method.to_owned(),
                secret,
                process: child,
            },
        );
        Ok(result)
    }
}
