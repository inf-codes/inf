export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE policy (id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL, quota INTEGER NOT NULL, autoArchive INTEGER NOT NULL, revision INTEGER NOT NULL, epoch INTEGER NOT NULL)",
      "INSERT INTO policy VALUES(1,lower(hex(randomblob(12))),-1,0,0,0)",
      "CREATE TABLE requests (id TEXT PRIMARY KEY, payload TEXT NOT NULL, result TEXT, state TEXT NOT NULL, session TEXT NOT NULL, epoch INTEGER NOT NULL, proof TEXT, proposal TEXT, expiresAt INTEGER NOT NULL)",
      "CREATE INDEX reviews ON requests(state, session, epoch, expiresAt)",
      "CREATE TABLE links (sourceChatId TEXT PRIMARY KEY, chatId TEXT NOT NULL, id TEXT NOT NULL, session TEXT NOT NULL)",
      "CREATE TABLE chains (id TEXT PRIMARY KEY, origin TEXT NOT NULL UNIQUE, expiresAt INTEGER NOT NULL, quota INTEGER NOT NULL, epoch INTEGER NOT NULL, session TEXT NOT NULL, stopped INTEGER NOT NULL DEFAULT 0)",
      "CREATE TABLE assignments (taskId TEXT PRIMARY KEY, chainId TEXT NOT NULL REFERENCES chains(id), coordinator TEXT NOT NULL, worker TEXT NOT NULL, archiveRevision INTEGER, chatRevision INTEGER NOT NULL)",
      "CREATE TABLE deliveries (seq INTEGER PRIMARY KEY, taskId TEXT NOT NULL REFERENCES assignments(taskId), chainId TEXT NOT NULL REFERENCES chains(id), sender TEXT NOT NULL, recipient TEXT NOT NULL, text TEXT NOT NULL, providerId TEXT NOT NULL, model TEXT, expectedRevision INTEGER NOT NULL, previousTurn TEXT, sourceTurn TEXT, turnId TEXT UNIQUE, status TEXT NOT NULL, assignment INTEGER NOT NULL, final INTEGER NOT NULL, createdAt INTEGER NOT NULL)",
      "CREATE INDEX chain_history ON deliveries(chainId, seq)",
      "CREATE INDEX inbox ON deliveries(recipient, seq)",
      "CREATE INDEX outbox ON deliveries(sender, seq)",
      "CREATE INDEX task_history ON deliveries(taskId, seq)",
      "CREATE INDEX live ON deliveries(status, seq)",
    ],
  },
];
