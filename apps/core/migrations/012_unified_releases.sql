-- A durable intent lets startup finish a package switch if the process
-- stopped after the plugin's own SQLite migration but before Core committed.
ALTER TABLE view_packages ADD COLUMN pending TEXT;
