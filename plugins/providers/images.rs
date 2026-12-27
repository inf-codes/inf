use super::{Runtime, Turn, valid};
use crate::{chats::attachments::CHUNK, storage::Store};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use inf_codes_providers::{GeneratedImage, MAX_IMAGE_BYTES};
use inf_codes_sync::{ActionError, Outcome};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ImageRequest {
    id: String,
    turn_id: String,
    image_id: String,
    offset: usize,
}

impl Turn {
    pub(super) fn image(
        &mut self,
        store: &Store,
        image: &GeneratedImage,
    ) -> Result<(), ActionError> {
        let mut row = json!(image);
        row["kind"] = json!("imageGeneration");
        self.record_activity(row);
        if let Some(bytes) = image.bytes() {
            // Never publish a reference until both the BLOB and its timeline
            // entry are durable. No image bytes go into snapshots or details.
            if let Err(error) = self.checkpoint_with_image(store, Some((&image.id, bytes))) {
                self.record_activity(json!({
                    "kind":"imageGeneration","id":image.id,"status":"unavailable"
                }));
                return Err(error);
            }
        }
        Ok(())
    }
}

impl Runtime {
    pub(super) fn read_image(&self, req: ImageRequest) -> Outcome {
        if !valid(&req.id, 128)
            || !valid(&req.turn_id, 128)
            || !valid(&req.image_id, 32)
            || req.offset >= MAX_IMAGE_BYTES
        {
            return Err(ActionError::InvalidPayload);
        }
        let data = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT coalesce(substr(i.data,?4+1,?5),x'') FROM provider_images i
                     JOIN chat_messages m ON m.turn_id=i.turn_id
                     WHERE m.chat_id=?1 AND m.role='user' AND i.turn_id=?2 AND i.image_id=?3",
                    params![
                        req.id,
                        req.turn_id,
                        req.image_id,
                        req.offset as i64,
                        CHUNK as i64
                    ],
                    |row| row.get::<_, Vec<u8>>(0),
                )
                .optional()
            })
            .map_err(|_| ActionError::Failed)?
            .ok_or(ActionError::Unavailable)?;
        if data.is_empty() {
            return Err(ActionError::InvalidPayload);
        }
        Ok(json!({"data": STANDARD.encode(data)}))
    }
}
