export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE reports (run_id TEXT PRIMARY KEY NOT NULL, scheduled_at INTEGER NOT NULL, label TEXT NOT NULL, chat_count INTEGER NOT NULL)",
    ],
  },
  {
    version: 2,
    sql: [
      "CREATE TABLE automations ( id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1, requestId TEXT UNIQUE NOT NULL, request TEXT NOT NULL, source TEXT NOT NULL, workspaceId TEXT NOT NULL, projectId TEXT NOT NULL, agent TEXT NOT NULL, plan TEXT NOT NULL, nextAt INTEGER, paused INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, activeId TEXT, stopping INTEGER NOT NULL DEFAULT 0, notice TEXT )",
      "CREATE INDEX due ON automations(archived, paused, nextAt)",
      "CREATE TABLE attempts ( id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES automations(id), chatId TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL, timezone TEXT NOT NULL, startedAt INTEGER NOT NULL, status TEXT NOT NULL, phase TEXT NOT NULL, turnId TEXT, error TEXT, checkedAt INTEGER NOT NULL DEFAULT 0 )",
      "CREATE INDEX history ON attempts(taskId,startedAt)",
      "CREATE UNIQUE INDEX one_live_attempt ON attempts(taskId) WHERE status = 'running'",
    ],
  },
  {
    version: 3,
    sql: [
      "CREATE TABLE proposals (turnId TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL, proof TEXT NOT NULL, draft TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0)",
      "CREATE INDEX pending ON proposals(source, dismissed)",
    ],
  },
  {
    version: 4,
    sql: [
      "ALTER TABLE attempts ADD COLUMN steps TEXT",
      "UPDATE attempts SET steps=(SELECT json_extract(plan,'$.steps') FROM automations WHERE activeId=attempts.id) WHERE status='running'",
    ],
  },
];
