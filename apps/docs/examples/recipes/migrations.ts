export const migrations = [
  {
    version: 1,
    sql: ["CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)"],
  },
  {
    version: 2,
    sql: ["ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0"],
  },
];
