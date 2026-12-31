export const migrations = [
  {
    version: 1,
    sql: ["CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)"],
  },
];
