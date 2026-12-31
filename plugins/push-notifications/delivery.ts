import type { Input, PluginContext, Turn } from "@inf.codes/plugin-sdk/server";
import {
  accepts,
  type Channel,
  channels,
  day,
  enabled,
  type Kind,
  type Notice,
  type Preferences,
  type Routing,
  receiptMs,
  releaseAt,
  type Sync,
} from "./model.ts";
import { type Db, invalid, key, ownLevel, preferences } from "./store.ts";

export type Pending = Notice &
  Routing & { mask: number; mobile: number; target: string | null };
const presence = 25_000;
const coalesce = 2_000;

export function event(turn: Pick<Turn, "status" | "initiator">): Kind | null {
  if (turn.initiator === "fork") return null;
  switch (turn.status) {
    case "waiting_for_input":
      return "input";
    case "completed":
      return "finished";
    case "failed":
      return "error";
    default:
      return null;
  }
}

async function audience(db: Db, settings: Preferences, now: number) {
  const clients = await db.all<{
    channel: number;
    active: number;
    focus: string | null;
    allowed: number;
    seen: number;
  }>({
    sql: "SELECT channel,active,focus,allowed,seen FROM clients WHERE seen>? ORDER BY seen DESC LIMIT 256",
    params: [now - 120_000],
  });
  const focus = new Set<string>();
  const phone = await db.get<{ registeredAt: number }>({
    sql: "SELECT registeredAt FROM devices ORDER BY registeredAt LIMIT 1",
  });
  let mask = phone ? channels.mobile : 0;
  let active = 0;
  for (const client of clients) {
    if (client.seen > now - presence) {
      if (client.focus) focus.add(client.focus);
      if (client.allowed && client.channel !== channels.mobile)
        mask |= client.channel;
    }
    if (client.allowed && client.active > now - 120_000)
      active |= client.channel;
  }
  mask &= enabled(settings);
  const first = settings.activeDeviceFirst ? active & mask : 0;
  return {
    mask,
    first: first === mask ? 0 : first,
    focus,
    mobileSince: phone?.registeredAt,
  };
}

export async function pending(db: Db, now: number) {
  return db.all<Pending>({
    sql: `SELECT id,nodeId,chatId,kind,due,mask,first,ack,mobile,target FROM notices
      WHERE closed IS NULL AND due>=? ORDER BY due DESC LIMIT 256`,
    params: [now - day],
  });
}

export async function schedule(ctx: PluginContext, row: Pending) {
  if (!(row.mask & channels.mobile) || row.mobile) return;
  const dueAt = releaseAt(row, "mobile");
  await ctx.jobs.enqueue({
    job: "deliver",
    operationId: `push:${row.id}:${dueAt}`,
    dueAt,
  });
}

export async function close(db: Db, id: string, now: number) {
  await db.run({
    sql: "UPDATE notices SET closed=? WHERE id=? AND closed IS NULL",
    params: [now, id],
  });
}

export async function acknowledge(db: Db, id: string) {
  const now = Date.now();
  await db.run({
    sql: "UPDATE notices SET ack=? WHERE id=? AND closed IS NULL AND ack IS NULL AND due<=? AND due+?>?",
    params: [now, id, now, receiptMs, now],
  });
}

// The SDK exposes current chat heads, not a subscription to plugin events.
// Core advances updatedAt on every turn insertion and status change. Keep a
// per-chat watermark, so a busy profile can be scanned in bounded batches.
export async function scan(ctx: PluginContext, now: number) {
  const { db } = ctx;
  const { settings, installed } = await preferences(db);
  const { mask, first, focus, mobileSince } = await audience(db, settings, now);
  const chats = await ctx.chats.list();
  const live = new Set(chats.filter((c) => !c.archived).map((c) => c.id));
  const open = await pending(db, now);
  const stale = open.filter(
    (row) => row.chatId && (!live.has(row.chatId) || focus.has(row.chatId)),
  );
  for (let i = 0; i < stale.length; i += 100) {
    await db.batch({
      statements: stale.slice(i, i + 100).map((row) => ({
        sql: "UPDATE notices SET closed=? WHERE id=? AND closed IS NULL",
        params: [now, row.id],
      })),
    });
  }
  const cutoff = Math.max(installed, now - day);
  const seen = new Map<string, number>();
  let cursor = "";
  for (;;) {
    const rows = await db.all<{ chatId: string; stamp: number }>({
      sql: "SELECT chatId,stamp FROM heads WHERE stamp>=? AND chatId>? ORDER BY chatId LIMIT 500",
      params: [cutoff, cursor],
    });
    for (const { chatId, stamp } of rows) seen.set(chatId, stamp);
    if (rows.length < 500) break;
    cursor = rows[rows.length - 1].chatId;
  }
  const changed = chats
    .filter(
      (c) =>
        c.updatedAt !== null &&
        c.updatedAt >= cutoff &&
        (seen.get(c.id) ?? -1) < c.updatedAt,
    )
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  let created = false;
  for (const chat of changed.slice(0, 40)) {
    const chatId = chat.id;
    const stamp = chat.updatedAt ?? 0;
    const turn = chat.archived ? null : await ctx.turns.last({ chatId });
    const kind = turn && event(turn);
    const delegated = !!turn?.initiator?.split("/").includes("inf.inf-control");
    const source = JSON.stringify([
      turn?.id,
      turn?.status,
      turn?.interactionId,
    ]);
    // A client reconnecting after hours should not get a burst of old turns.
    // Phones can receive a background alert only after enrollment.
    const destinations =
      mask &
      ((stamp >= now - presence ? channels.desktop | channels.web : 0) |
        (mobileSince !== undefined && mobileSince <= stamp
          ? channels.mobile
          : 0));
    const own = destinations && kind ? await ownLevel(db, chatId) : "inherit";
    const announce = !!(
      destinations &&
      turn &&
      kind &&
      !focus.has(chatId) &&
      accepts(settings, own, delegated, kind)
    );
    // A racing poll can have read an older head. Update the watermark and
    // replace its outstanding alert atomically only if we still own that head.
    const writes = await db.batch({
      statements: [
        {
          sql: `INSERT INTO heads VALUES(?,?,?) ON CONFLICT(chatId) DO UPDATE SET stamp=excluded.stamp,
        source=excluded.source WHERE heads.stamp<excluded.stamp`,
          params: [chatId, stamp, source],
        },
        {
          sql: `UPDATE notices SET closed=? WHERE closed IS NULL AND chatId=? AND source<>?
        AND (kind<>'update' OR due<?)
        AND EXISTS(SELECT 1 FROM heads WHERE chatId=? AND stamp=? AND source=?)`,
          params: [now, chatId, source, stamp, chatId, stamp, source],
        },
        ...(announce && turn && kind
          ? [
              {
                sql: `INSERT OR IGNORE INTO notices(id,source,nodeId,chatId,kind,delegated,due,mask,first)
          SELECT lower(hex(randomblob(16))),?,?,?,?,?,?,?,? FROM heads WHERE chatId=? AND stamp=? AND source=?
          AND (SELECT revision FROM settings)=?
          AND coalesce((SELECT level FROM levels WHERE chatId=?),'inherit')=?
          AND NOT EXISTS(SELECT 1 FROM clients WHERE focus=? AND seen>?)`,
                params: [
                  source,
                  turn.executionNodeId,
                  chatId,
                  kind,
                  Number(delegated),
                  Math.max(stamp + coalesce, now),
                  destinations,
                  first & destinations,
                  chatId,
                  stamp,
                  source,
                  settings.revision,
                  chatId,
                  own,
                  chatId,
                  now - presence,
                ],
              },
            ]
          : []),
      ],
    });
    if (writes[2]?.changes) created = true;
  }
  return { created, more: changed.length > 40 };
}

export async function sync(ctx: PluginContext, input: Input): Promise<Sync> {
  const { db } = ctx;
  const now = Date.now();
  const client = key(input, "client");
  if (
    typeof input.channel !== "string" ||
    !Object.hasOwn(channels, input.channel) ||
    typeof input.allowed !== "boolean" ||
    typeof input.active !== "boolean"
  )
    invalid();
  const channel = input.channel as Channel;
  const focus = input.focus == null ? null : key(input, "focus");
  // A fresh profile with no delivery destinations should not broadcast a
  // settings change to every paired client on each presence check.
  if (
    !input.allowed &&
    !(await db.get({
      sql: "SELECT 1 AS available FROM devices UNION ALL SELECT 1 FROM clients WHERE allowed=1 AND seen>? LIMIT 1",
      params: [now - 120_000],
    }))
  )
    return { notices: [], dismissed: [], now, next: 5000 };
  const recent = await db.get<{ seen: number; active: number }>({
    sql: "SELECT seen,active FROM clients WHERE id=? AND channel=? AND allowed=? AND focus IS ?",
    params: [client, channels[channel], Number(input.allowed), focus],
  });
  if (
    !recent ||
    recent.seen <= now - 10_000 ||
    (input.active && recent.active <= now - 10_000)
  )
    await db.run({
      sql: `INSERT INTO clients VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      channel=excluded.channel,allowed=excluded.allowed,focus=excluded.focus,seen=excluded.seen,
      active=max(clients.active,excluded.active) WHERE clients.seen<=excluded.seen`,
      params: [
        client,
        channels[channel],
        Number(input.allowed),
        focus,
        now,
        input.active ? now : 0,
      ],
    });
  const { created, more } = await scan(ctx, now);
  const notices: Notice[] = [];
  let next = more ? 500 : 5_000;
  const rows = await pending(db, now);
  if (created) {
    const earliest = rows
      .filter((r) => !r.mobile && (r.mask & channels.mobile) !== 0)
      .sort((a, b) => releaseAt(a, "mobile") - releaseAt(b, "mobile"))[0];
    if (earliest) await schedule(ctx, earliest);
  }
  if (channel !== "mobile" && input.allowed) {
    for (const row of rows) {
      if (
        !(row.mask & channels[channel]) ||
        (row.target && row.target !== client)
      )
        continue;
      const wait = releaseAt(row, channel) - now;
      if (wait < -presence) continue;
      if (wait > 0) {
        next = Math.min(next, wait);
        continue;
      }
      const { id, chatId, nodeId, kind } = row;
      notices.push({ id, nodeId, chatId, kind });
    }
  }
  const since =
    typeof input.since === "number" && Number.isSafeInteger(input.since)
      ? input.since
      : 0;
  const closed = await db.all<{ chatId: string }>({
    sql: `SELECT chatId FROM notices n WHERE closed>=? AND chatId<>''
      AND NOT EXISTS(SELECT 1 FROM notices o WHERE o.chatId=n.chatId AND o.closed IS NULL)
      GROUP BY chatId ORDER BY max(closed) DESC LIMIT 256`,
    params: [Math.max(now - day, since)],
  });
  return {
    notices,
    dismissed: closed.map((c) => c.chatId),
    now,
    next: Math.max(250, next),
  };
}

// Outbound RPC is intentionally a fixed, private update. Never relay caller
// text, including a chat title, command, error, or agent-provided preview.
export async function send(ctx: PluginContext, input: Input, test: boolean) {
  const now = Date.now();
  const { db } = ctx;
  const { settings } = await preferences(db);
  const { mask, focus } = await audience(db, settings, now);
  const operation = key(input, "operationId");
  const source = (test ? "test:" : "send:") + operation;
  let nodeId: string;
  let chatId = "";
  let target: string | null = null;
  let recipients = mask;
  if (test) {
    if (
      typeof input.channel !== "string" ||
      !Object.hasOwn(channels, input.channel)
    )
      invalid();
    const channel = input.channel as Channel;
    recipients = channels[channel] & enabled(settings);
    nodeId = key(input, "nodeId");
    if (channel === "mobile") {
      const phone = await db.get<{ id: string }>({
        sql: "SELECT id FROM devices WHERE device=? AND nodeId=?",
        params: [key(input, "device"), nodeId],
      });
      if (!phone) invalid();
      target = phone.id;
    } else target = key(input, "client");
  } else {
    chatId = key(input, "chatId");
    if (
      focus.has(chatId) ||
      (await ctx.chats.get({ chatId })).archived ||
      !accepts(settings, await ownLevel(db, chatId), false, "update")
    )
      return { queued: false };
    const turn = await ctx.turns.last({ chatId });
    if (!turn) invalid();
    nodeId = turn.executionNodeId;
  }
  if (!recipients) return { queued: false };
  const result = await db.run({
    sql: `INSERT OR IGNORE INTO notices(id,source,nodeId,chatId,kind,delegated,due,mask,first,target)
      VALUES(lower(hex(randomblob(16))),?,?,?,?,0,?,?,0,?)`,
    params: [
      source,
      nodeId,
      chatId,
      test ? "test" : "update",
      now,
      recipients,
      target,
    ],
  });
  if (result.changes && recipients & channels.mobile)
    await ctx.jobs.run({ job: "deliver" });
  return { queued: !!result.changes };
}
