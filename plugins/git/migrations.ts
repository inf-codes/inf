export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE viewed (workspace TEXT NOT NULL, target TEXT NOT NULL, path TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(workspace, target, path)) WITHOUT ROWID",
    ],
  },
];
