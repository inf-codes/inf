use super::{ID, Runtime, Selection, State, context};
use anyhow::Result;
use inf_codes_sync::{ActionError, Host};
use std::sync::Arc;
use tokio::sync::Semaphore;

pub(super) fn install(runtime: &Arc<Runtime>, host: &mut Host) -> Result<Arc<Semaphore>> {
    runtime.register_text_models(host, ID)?;
    Ok(runtime.text_slots.clone())
}

pub(super) fn connection(
    state: &State,
    choice: &Selection,
    saving: bool,
) -> Result<u64, ActionError> {
    let Selection { provider, model } = choice;
    let version = state.text_connection(provider)?;
    if !inf_codes_providers::text::valid_model(model)
        || !state
            .text_catalog
            .offered(provider, model)
            .unwrap_or(!saving)
    {
        return Err(ActionError::Unavailable);
    }
    Ok(version)
}

pub(super) async fn complete(runtime: &Runtime, choice: &Selection, text: &str) -> Option<String> {
    runtime
        .engine
        .text_worker(&choice.provider)?
        .complete(
            &choice.model,
            context::INSTRUCTIONS,
            text,
            context::MAX_REPLY,
        )
        .await
}
