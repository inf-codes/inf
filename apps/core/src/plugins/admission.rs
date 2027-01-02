//! Trusted plugins decide queue policy and available capacity. The host
//! serializes those decisions with the underlying state transitions.
use super::{Core, Error, Invocation, Manifest, Request, Result, denied};
use serde::Deserialize;
use serde_json::json;
use std::sync::MutexGuard;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Definition {
    pub(super) method: String,
}

impl Manifest {
    pub(super) fn is_admission(&self, method: &str) -> bool {
        self.admission.as_ref().is_some_and(|a| a.method == method)
    }

    pub(super) fn is_scheduler(&self, method: &str) -> bool {
        self.queue_policy
            .as_ref()
            .is_some_and(|a| a.method == method)
    }
}

pub(super) fn validate(manifest: &Manifest) -> Result<()> {
    if manifest.admission.is_some() != manifest.has("turns.admit")
        || manifest.queue_policy.is_some() != manifest.has("turns.schedule")
    {
        return Err(denied());
    }
    if let Some(policy) = &manifest.queue_policy
        && (manifest.optional
            || manifest.provider.is_some()
            || manifest.is_admission(&policy.method))
    {
        return Err(denied());
    }
    for Definition { method } in manifest.admission.iter().chain(&manifest.queue_policy) {
        if !manifest.methods.contains(method)
            || method.starts_with("provider.")
            || method.starts_with("worker.")
            || matches!(method.as_str(), "tool.run" | "peer.handle")
            || manifest.is_context_method(method)
        {
            return Err(Error::new("invalid_manifest", "Invalid scheduling method"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Decision {
    allow: bool,
    // Informational only. The policy, including any automatic limits, lives in TS.
    #[serde(rename = "limit", deserialize_with = "Deserialize::deserialize")]
    _limit: Option<u32>,
    #[serde(rename = "overallLimit", deserialize_with = "Deserialize::deserialize")]
    _overall_limit: Option<u32>,
}

impl Core {
    pub(crate) fn has_scheduler(&self) -> bool {
        self.0.plugins.scheduler.is_some()
    }

    pub(crate) fn queue_decision<T: serde::de::DeserializeOwned>(
        &self,
        _gate: &MutexGuard<'_, ()>,
        params: serde_json::Value,
    ) -> Result<T> {
        let (plugin, method) = self
            .0
            .plugins
            .scheduler
            .as_ref()
            .ok_or_else(|| Error::new("queue_unavailable", "No queue policy installed"))?;
        let output = self.invoke_method(
            Request {
                plugin: plugin.clone(),
                method: method.clone(),
                params,
            },
            &[],
            Invocation::Schedule,
        )?;
        serde_json::from_value(output)
            .map_err(|_| Error::new("invalid_policy", "Invalid queue decision"))
    }

    pub(crate) fn admission_lock(&self) -> Result<MutexGuard<'_, ()>> {
        self.0
            .admission
            .lock()
            .map_err(|_| Error::new("internal", "Admission lock poisoned"))
    }

    // Serialize the decision and the following claim across all transports.
    // Release the database lock before invoking the isolated JS worker.
    pub(crate) fn admits_turn(&self, _gate: &MutexGuard<'_, ()>) -> Result<bool> {
        let hooks = self
            .0
            .plugins
            .snapshot()
            .into_values()
            .filter(|plugin| plugin.manifest.admission.is_some())
            .collect::<Vec<_>>();
        if hooks.is_empty() {
            return Ok(true);
        }
        let input = {
            let db = self.0.db.read()?;
            // Each profile owns one node. Counts are authoritative for this
            // Core only, never inferred from stale snapshots of remote peers.
            let (node, running, overall): (String, i64, i64) = db.query_row(
                "SELECT node_id, (SELECT count(*) FROM turns WHERE execution_node_id=node_id
                 AND status IN ('running','waiting_for_input')),
                 (SELECT count(*) FROM turns WHERE status IN ('running','waiting_for_input')) FROM identity",
                [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            json!({"running":running,"overallRunning":overall,"nodeId":node,
                "availableParallelism":std::thread::available_parallelism().map_or(1, usize::from)})
        };
        for plugin in hooks {
            let manifest = &plugin.manifest;
            if plugin.optional() && !Self::enabled(&*self.0.db.read()?, &manifest.id)? {
                continue;
            }
            let output = self.invoke_method(
                Request {
                    plugin: manifest.id.clone(),
                    method: manifest.admission.as_ref().unwrap().method.clone(),
                    params: input.clone(),
                },
                &[],
                Invocation::Admission,
            )?;
            let decision: Decision = serde_json::from_value(output)
                .map_err(|_| Error::new("invalid_admission", "Malformed admission decision"))?;
            if !decision.allow {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins;
    use serde_json::Value;

    fn valid(input: Value) -> bool {
        serde_json::from_value::<Manifest>(input).is_ok_and(|manifest| manifest.validate().is_ok())
    }

    #[test]
    fn admission_requires_a_private_export_and_trusted_permission() {
        let input = json!({
            "id":"fixture.limit", "version":"1.0.0", "entries":{"server":"server.js"},
            "methods":["decide"], "permissions":["turns.admit"], "admission":{"method":"decide"}
        });
        assert!(valid(input.clone()));
        let package = json!({"manifest":input,"source":"export default () => null"});
        assert!(plugins::check_unified(&package, None).is_err());
        let mut changed = package.clone();
        changed["manifest"]["admission"]["method"] = json!("changed");
        changed["manifest"]["methods"] = json!(["changed"]);
        assert!(plugins::check_unified(&changed, Some(&package)).is_err());
        for (field, value) in [
            ("permissions", json!([])),
            ("methods", json!(["other"])),
            ("admission", json!({"method":"decide","unknown":true})),
            ("admission", Value::Null),
        ] {
            let mut bad = input.clone();
            bad[field] = value;
            assert!(!valid(bad));
        }
        for name in ["provider.respond", "worker.x", "tool.run"] {
            let mut bad = input.clone();
            bad["methods"] = json!([name]);
            bad["admission"]["method"] = json!(name);
            assert!(!valid(bad));
        }
        let mut bad = input;
        bad.as_object_mut().unwrap().remove("admission");
        assert!(!valid(bad));
    }

    #[test]
    fn malformed_admission_cannot_grant_a_slot() {
        let input = json!({"allow":true,"limit":2,"overallLimit":null});
        assert!(
            serde_json::from_value::<Decision>(input.clone())
                .unwrap()
                .allow
        );
        for wrong in [
            json!({"allow":true}),
            json!({"allow":1,"limit":null,"overallLimit":null}),
            json!({"allow":true,"limit":2,"overallLimit":-1}),
            json!({"allow":true,"limit":1.5,"overallLimit":null}),
        ] {
            assert!(serde_json::from_value::<Decision>(wrong).is_err());
        }
    }
}
