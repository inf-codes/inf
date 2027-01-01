export const migrations = [
  {
    version: 1,
    sql: ["CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)"],
  },
];
