import {
  type Input,
  integer,
  type PluginContext,
  PluginError,
  type Statement,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  type Choice,
  day,
  type Kind,
  type Level,
  levels,
  type Preferences,
  type Status,
} from "./model.ts";

export type Db = PluginContext["db"];

export function invalid(): never {
  throw new PluginError(
    "invalid_params",
    "Invalid notification settings or destination.",
  );
}

export function key(input: Input, name: string) {
  const value = text(input, name);
  if (!/^[\w.:-]{1,128}$/.test(value)) invalid();
  return value;
}

function choice(value: unknown): Choice {
  if (
    typeof value !== "string" ||
    (value !== "inherit" && !Object.hasOwn(levels, value))
  )
    invalid();
  return value as Choice;
}

export async function preferences(db: Db) {
  const row = await db.get<{
    revision: number;
    webEnabled: number;
    desktopEnabled: number;
    mobileEnabled: number;
    activeDeviceFirst: number;
    defaultLevel: Level;
    childLevel: Choice;
    installed: number;
    lastPush: Status["lastPush"];
  }>({ sql: "SELECT * FROM settings" });
  if (!row)
    throw new PluginError("state_error", "Notifications are unavailable.");
  const { installed, lastPush, revision, defaultLevel, childLevel } = row;
  const settings: Preferences = {
    revision,
    defaultLevel,
    childLevel,
    webEnabled: !!row.webEnabled,
    desktopEnabled: !!row.desktopEnabled,
    mobileEnabled: !!row.mobileEnabled,
    activeDeviceFirst: !!row.activeDeviceFirst,
  };
  return { installed, lastPush, settings };
}

export async function ownLevel(db: Db, chatId: string): Promise<Choice> {
  const row = await db.get<{ level: Level }>({
    sql: "SELECT level FROM levels WHERE chatId=?",
    params: [chatId],
  });
  return row?.level ?? "inherit";
}

export async function status(db: Db, input: Input): Promise<Status> {
  const { settings, lastPush } = await preferences(db);
  const own =
    input.chatId === undefined
      ? "inherit"
      : await ownLevel(db, key(input, "chatId"));
  const devices = await db.all<{
    id: string;
    registeredAt: number;
    current: number;
  }>({
    sql: "SELECT id,registeredAt,device=? AS current FROM devices ORDER BY registeredAt DESC",
    params: [input.device === undefined ? "" : key(input, "device")],
  });
  const unread = await db.all<{ id: string; chatId: string; kind: Kind }>({
    sql: "SELECT id,chatId,kind FROM notices WHERE closed IS NULL AND chatId<>'' AND due>=? ORDER BY due DESC LIMIT 100",
    params: [Date.now() - day],
  });
  return { settings, lastPush, own, devices, unread };
}

export async function configure(db: Db, input: Input) {
  const revision = integer(input, "expectedRevision");
  const field = text(input, "field");
  let value: string | number;
  switch (field) {
    case "webEnabled":
    case "desktopEnabled":
    case "mobileEnabled":
    case "activeDeviceFirst":
      if (typeof input.value !== "boolean") invalid();
      value = Number(input.value);
      break;
    case "defaultLevel":
    case "childLevel":
      value = choice(input.value);
      if (field === "defaultLevel" && value === "inherit") invalid();
      break;
    default:
      invalid();
  }
  const [changed] = await db.batch({
    statements: [
      {
        sql: `UPDATE settings SET ${field}=?,revision=revision+1 WHERE revision=?`,
        params: [value, revision],
      },
      ...trim(),
    ],
  });
  if (!changed.changes)
    throw new PluginError(
      "revision_conflict",
      "Notification settings changed. Refresh and try again.",
    );
  return { ok: true };
}

export async function setLevel(ctx: PluginContext, input: Input) {
  const chatId = key(input, "chatId");
  const own = choice(input.level);
  if ((await ctx.chats.get({ chatId })).archived) invalid();
  await ctx.db.batch({
    statements: [
      own === "inherit"
        ? { sql: "DELETE FROM levels WHERE chatId=?", params: [chatId] }
        : {
            sql: "INSERT INTO levels VALUES(?,?) ON CONFLICT(chatId) DO UPDATE SET level=excluded.level",
            params: [chatId, own],
          },
      ...trim(),
    ],
  });
  return { own };
}

// Policies may change during the active-device delay. Never revive work after
// a channel is switched back on or a chat is unmuted.
function trim(): Statement[] {
  return [
    {
      sql: "UPDATE notices SET mask=mask & (SELECT webEnabled+2*desktopEnabled+4*mobileEnabled FROM settings) WHERE closed IS NULL",
    },
    {
      sql: `UPDATE notices SET closed=? WHERE closed IS NULL AND (mask=0 OR (kind<>'test' AND
      coalesce((SELECT level FROM levels WHERE levels.chatId=notices.chatId),
      (SELECT CASE WHEN delegated=1 AND childLevel<>'inherit' THEN childLevel ELSE defaultLevel END FROM settings))
      IN ('muted',CASE WHEN kind IN ('finished','update') THEN 'input-only' ELSE 'muted' END)))`,
      params: [Date.now()],
    },
  ];
}

export async function register(db: Db, input: Input) {
  const device = key(input, "device");
  const nodeId = key(input, "nodeId");
  const token = text(input, "token");
  if (
    token.length > 512 ||
    !/^Expo(?:nent)?PushToken\[[a-zA-Z0-9_-]+\]$/.test(token)
  )
    invalid();
  const existing = await db.get<{ id: string; matches: number }>({
    sql: "SELECT id,token=? AND nodeId=? AS matches FROM devices WHERE device=?",
    params: [token, nodeId, device],
  });
  if (input.renew === true && !existing) return { registered: false };
  if (existing?.matches) return { registered: true };
  // Rotate the registration ID along with a token. Old Expo receipts cannot
  // revoke a more recent registration, even on the same phone.
  const result = await db.run({
    sql: `INSERT OR REPLACE INTO devices(id,device,token,nodeId,registeredAt)
      SELECT lower(hex(randomblob(16))),?,?,?,? WHERE (SELECT mobileEnabled FROM settings)=1
      AND ((SELECT count(*) FROM devices)<32 OR EXISTS(SELECT 1 FROM devices WHERE device=? OR token=?))
      AND (?=0 OR EXISTS(SELECT 1 FROM devices WHERE device=? AND id=?))`,
    params: [
      device,
      token,
      nodeId,
      Date.now(),
      device,
      token,
      Number(input.renew === true),
      device,
      existing?.id ?? "",
    ],
  });
  if (!result.changes && !input.renew)
    throw new PluginError(
      "unavailable",
      "Enable mobile delivery and check the device limit.",
    );
  return { registered: !!result.changes };
}
