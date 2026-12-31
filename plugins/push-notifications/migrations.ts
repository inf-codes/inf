export const migrations = [
  {
    version: 1,
    sql: [
      "CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, webEnabled INTEGER NOT NULL, desktopEnabled INTEGER NOT NULL, mobileEnabled INTEGER NOT NULL, activeDeviceFirst INTEGER NOT NULL, defaultLevel TEXT NOT NULL, childLevel TEXT NOT NULL, installed INTEGER NOT NULL, lastPush TEXT)",
      "INSERT INTO settings VALUES (1,0,1,1,1,0,'all','input-only',CAST(unixepoch('subsec')*1000 AS INTEGER),NULL)",
      "CREATE TABLE levels (chatId TEXT PRIMARY KEY, level TEXT NOT NULL)",
      "CREATE TABLE clients (id TEXT PRIMARY KEY, channel INTEGER NOT NULL, allowed INTEGER NOT NULL, focus TEXT, seen INTEGER NOT NULL, active INTEGER NOT NULL)",
      "CREATE TABLE devices (id TEXT PRIMARY KEY, device TEXT NOT NULL UNIQUE, token TEXT NOT NULL UNIQUE, nodeId TEXT NOT NULL, registeredAt INTEGER NOT NULL)",
      "CREATE TABLE heads (chatId TEXT PRIMARY KEY, stamp INTEGER NOT NULL, source TEXT NOT NULL)",
      "CREATE TABLE notices (id TEXT PRIMARY KEY, source TEXT NOT NULL UNIQUE, nodeId TEXT NOT NULL, chatId TEXT NOT NULL, kind TEXT NOT NULL, delegated INTEGER NOT NULL, due INTEGER NOT NULL, mask INTEGER NOT NULL, first INTEGER NOT NULL, ack INTEGER, closed INTEGER, mobile INTEGER NOT NULL DEFAULT 0, target TEXT)",
      "CREATE INDEX inbox ON notices(closed,due)",
      "CREATE INDEX perChat ON notices(chatId,closed)",
      "CREATE TABLE tickets (ticket TEXT PRIMARY KEY, registration TEXT NOT NULL, sent INTEGER NOT NULL, checkAt INTEGER NOT NULL)",
      "CREATE INDEX pending ON tickets(checkAt)",
    ],
  },
];
