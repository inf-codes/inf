export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE limits (id INTEGER PRIMARY KEY CHECK(id=1), hostLimit INTEGER CHECK(hostLimit BETWEEN 1 AND 10000), overallLimit INTEGER CHECK(overallLimit BETWEEN 1 AND 10000), revision INTEGER NOT NULL CHECK(revision>=0))",
      "INSERT INTO limits(id, revision) VALUES(1, 0)",
    ],
  },
];
