export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE proposals(id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL, turnId TEXT NOT NULL, name TEXT NOT NULL, colors TEXT NOT NULL, UNIQUE(turnId,name COLLATE NOCASE), UNIQUE(turnId,colors))",
      "CREATE INDEX by_chat ON proposals(source)",
    ],
  },
];
