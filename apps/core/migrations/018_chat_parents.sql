-- Roots and existing chats have no parent. Tombstoning a parent leaves the
-- original link intact so retries can verify the creation request.
ALTER TABLE chats ADD COLUMN parent_chat_id TEXT REFERENCES chats(id);

CREATE TRIGGER immutable_chat_parent BEFORE UPDATE OF parent_chat_id ON chats
WHEN NEW.parent_chat_id IS NOT OLD.parent_chat_id
BEGIN
    SELECT RAISE(ABORT, 'Chat parent cannot change');
END;
