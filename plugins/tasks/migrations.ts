export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE tasks (taskId INTEGER PRIMARY KEY, chatId TEXT NOT NULL, title TEXT NOT NULL, priority TEXT NOT NULL CHECK(priority IN ('low', 'normal', 'high')), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')), revision INTEGER NOT NULL DEFAULT 1, operationId TEXT UNIQUE, request TEXT NOT NULL)",
      "CREATE INDEX tasks_status ON tasks(status, taskId)",
      "CREATE INDEX tasks_chat_status ON tasks(chatId, status, taskId)",
    ],
  },
];
