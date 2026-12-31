export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE memories (id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), active INTEGER NOT NULL CHECK(active IN (0,1)), projectId TEXT CHECK(projectId IS NULL OR length(projectId)>0), name TEXT NOT NULL, summary TEXT NOT NULL, details TEXT NOT NULL, kind TEXT NOT NULL, tags TEXT NOT NULL, importance INTEGER NOT NULL CHECK(importance BETWEEN 0 AND 100), pinned INTEGER NOT NULL CHECK(pinned IN (0,1)), createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, sourceChatId TEXT, sourceTurnId TEXT, reason TEXT NOT NULL, searchText TEXT, PRIMARY KEY(id, version))",
      "CREATE UNIQUE INDEX one_active_version ON memories(id) WHERE active=1",
      "CREATE UNIQUE INDEX unique_name ON memories(ifnull(projectId,''),name) WHERE active=1",
      "CREATE INDEX catalog ON memories(projectId,pinned DESC,importance DESC,updatedAt DESC) WHERE active=1",
    ],
  },
];
