export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE launches (chatId TEXT PRIMARY KEY NOT NULL, repo TEXT NOT NULL COLLATE NOCASE, itemId TEXT NOT NULL, workspaceId TEXT NOT NULL, providerId TEXT NOT NULL)",
      "CREATE INDEX launches_repo ON launches(repo, itemId)",
    ],
  },
];
