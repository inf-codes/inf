import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

export const digest = (text: string) =>
  createHash("sha256").update(text).digest("base64url");

// This database never holds a private key, bearer token, conversation, tool
// arguments or result. Short-lived pairing and consent remain in RAM.
export function store(path = ":memory:", now = Date.now) {
  const db = new Database(path, { create: true, strict: true });
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS grants (
      device TEXT PRIMARY KEY,access TEXT UNIQUE NOT NULL,access_until INTEGER NOT NULL,
      refresh TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS retired_refresh (
      token TEXT PRIMARY KEY,device TEXT NOT NULL REFERENCES grants(device) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS retired_by_device ON retired_refresh(device);
    CREATE INDEX IF NOT EXISTS retired_by_expiry ON retired_refresh(expires);
    CREATE TABLE IF NOT EXISTS writes (
      device TEXT NOT NULL REFERENCES grants(device) ON DELETE CASCADE,
      operation TEXT NOT NULL,created INTEGER NOT NULL,
      PRIMARY KEY (device,operation)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS writes_by_age ON writes(created);
  `);
  const lookup = (
    token: "access" | "refresh",
    expiry: "access_until" | "expires",
  ) =>
    db.query<{ device: string }, [string, number]>(
      `SELECT device FROM grants WHERE ${token}=? AND ${expiry}>?`,
    );
  const access = lookup("access", "access_until");
  const refresh = lookup("refresh", "expires");
  const active = db.query("SELECT 1 FROM grants WHERE device=? AND expires>?");
  const save = db.query(`INSERT INTO grants VALUES(?,?,?,?,?)
      ON CONFLICT(device) DO UPDATE SET access=excluded.access,
      access_until=excluded.access_until,refresh=excluded.refresh,expires=excluded.expires`);
  // Keep the digest of each rotated refresh token until its original expiry.
  // A second use requires new consent for this device only (RFC 9700 §4.14).
  const retire = db.query(
    "INSERT INTO retired_refresh SELECT refresh,device,expires FROM grants WHERE device=? AND expires>?",
  );
  const reused = db.query<{ device: string }, [string, number]>(
    "SELECT device FROM retired_refresh WHERE token=? AND expires>?",
  );
  const sweepTokens = db.query("DELETE FROM retired_refresh WHERE expires<=?");
  const persist = db.transaction(
    (device: string, token: string, renewal: string) => {
      const time = now();
      retire.run(device, time);
      save.run(
        device,
        digest(token),
        time + 3600000,
        digest(renewal),
        time + 30 * 86400000,
      );
    },
  );
  const revoke = db.query("DELETE FROM grants WHERE device=?");
  const reserve = db.query("INSERT OR IGNORE INTO writes VALUES(?,?,?)");
  const sweepGrants = db.query("DELETE FROM grants WHERE expires<=?");
  const sweepWrites = db.query("DELETE FROM writes WHERE created<=?");
  return {
    save: persist,
    reused(token: string) {
      return reused.get(digest(token), now())?.device;
    },
    access(token: string) {
      return access.get(digest(token), now())?.device;
    },
    refresh(token: string) {
      return refresh.get(digest(token), now())?.device;
    },
    active(device: string) {
      return !!active.get(device, now());
    },
    revoke(device: string) {
      revoke.run(device);
    },
    reserve(device: string, operation: string) {
      return reserve.run(device, digest(operation), now()).changes === 1;
    },
    sweep() {
      sweepTokens.run(now());
      sweepGrants.run(now());
      sweepWrites.run(now() - 30 * 86400000);
    },
    close() {
      db.close();
    },
  };
}
export type Store = ReturnType<typeof store>;
