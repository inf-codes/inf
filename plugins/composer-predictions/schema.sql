CREATE TABLE IF NOT EXISTS composer_predictions (
    chat TEXT NOT NULL,
    source TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    generation TEXT NOT NULL,
    status TEXT NOT NULL,
    suggestion TEXT,
    PRIMARY KEY (chat, source)
) WITHOUT ROWID;

-- Invalidate in the same transaction as the transcript change. A cache hit
-- can then avoid scanning, redacting and rebuilding up to 400 messages.
CREATE TRIGGER IF NOT EXISTS supersede_composer_prediction
AFTER INSERT ON chat_messages BEGIN
    DELETE FROM composer_predictions WHERE chat = NEW.chat_id;
END;
CREATE TRIGGER IF NOT EXISTS forget_composer_prediction
AFTER DELETE ON chat_messages BEGIN
    DELETE FROM composer_predictions WHERE chat = OLD.chat_id;
END;
CREATE TRIGGER IF NOT EXISTS revise_composer_prediction
AFTER UPDATE OF chat_id,id,role,turn_id,text ON chat_messages
WHEN OLD.chat_id IS NOT NEW.chat_id OR OLD.id IS NOT NEW.id
    OR OLD.role IS NOT NEW.role OR OLD.turn_id IS NOT NEW.turn_id
    OR OLD.text IS NOT NEW.text
BEGIN
    DELETE FROM composer_predictions WHERE chat IN (OLD.chat_id,NEW.chat_id);
END;
