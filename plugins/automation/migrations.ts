export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE reports (run_id TEXT PRIMARY KEY NOT NULL, scheduled_at INTEGER NOT NULL, label TEXT NOT NULL, chat_count INTEGER NOT NULL)",
    ],
  },
];
