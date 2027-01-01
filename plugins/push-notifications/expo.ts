import type { Json, PluginContext } from "@inf.codes/plugin-sdk/server";
import {
  acknowledge,
  type Pending,
  pending,
  scan,
  schedule,
} from "./delivery.ts";
import { appName, bodies, channels, day, releaseAt } from "./model.ts";
import { type Db, preferences } from "./store.ts";

type Phone = { id: string; token: string };
type Ticket = { status?: string; id?: unknown; details?: { error?: string } };
const checkDelay = 15 * 60_000;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function invalidate(db: Db, id: string) {
  await db.run({ sql: "DELETE FROM devices WHERE id=?", params: [id] });
}

// No token, receipt, provider response or transport error escapes the worker.
async function post(ctx: PluginContext, endpoint: string, body: Json) {
  try {
    const response = await ctx.http.request({ endpoint, body });
    if (response.status === 200 && object(response.body))
      return response.body.data;
  } catch {
    // A timeout may already have reached Expo. Don't replay an ambiguous send.
  }
  return null;
}

async function receipts(ctx: PluginContext, now: number) {
  const { db } = ctx;
  const rows = await db.all<{ ticket: string; registration: string }>({
    sql: "SELECT ticket,registration FROM tickets WHERE checkAt<=? ORDER BY checkAt LIMIT 80",
    params: [now],
  });
  if (!rows.length) return;
  const result = await post(ctx, "receipts", {
    ids: rows.map((row) => row.ticket),
  });
  for (const { ticket, registration } of rows) {
    const value = object(result) ? result[ticket] : null;
    const complete =
      object(value) && (value.status === "ok" || value.status === "error");
    if (
      complete &&
      value.status === "error" &&
      object(value.details) &&
      value.details.error === "DeviceNotRegistered"
    ) {
      await invalidate(db, registration);
    }
    await db.run(
      complete
        ? { sql: "DELETE FROM tickets WHERE ticket=?", params: [ticket] }
        : {
            sql: "UPDATE tickets SET checkAt=? WHERE ticket=?",
            params: [now + checkDelay, ticket],
          },
    );
  }
}

async function deliver(
  ctx: PluginContext,
  row: Pending,
  dismiss: boolean,
  now: number,
) {
  const { db } = ctx;
  const phones = await db.all<Phone>({
    sql: `SELECT id,token FROM devices WHERE registeredAt<=coalesce(
        (SELECT h.stamp FROM heads h JOIN notices n ON n.chatId=h.chatId
          AND n.source=h.source WHERE n.id=?),?)
       AND (? IS NULL OR id=?) LIMIT 32`,
    params: [row.id, row.due, row.target, row.target],
  });
  // Claim before HTTPS. Core serializes this worker, but a client may have
  // read the chat, muted it, or disabled mobile between the scan and the claim.
  const claim = await db.run(
    dismiss
      ? {
          sql: "UPDATE notices SET mobile=2 WHERE id=? AND mobile=1 AND closed IS NOT NULL",
          params: [row.id],
        }
      : {
          sql: `UPDATE notices SET mobile=1 WHERE id=? AND mobile=0 AND closed IS NULL AND (mask & 4)<>0
      AND (SELECT mobileEnabled FROM settings)=1 AND (kind='test' OR NOT EXISTS
      (SELECT 1 FROM clients WHERE focus=notices.chatId AND seen>?))`,
          params: [row.id, now - 25_000],
        },
  );
  if (!claim.changes || !phones.length) return 0;
  const { id, chatId, nodeId, kind } = row;
  const body: Json[] = phones.map(
    ({ token }): Json =>
      dismiss
        ? {
            to: token,
            data: { id, nodeId, chatId, kind: "dismiss" },
            _contentAvailable: true,
            priority: "normal",
          }
        : {
            to: token,
            title: appName,
            body: bodies[kind],
            data: { id, nodeId, chatId, kind },
            channelId: "chats",
            priority: "high",
            sound: "default",
          },
  );
  const result = await post(ctx, "expo", body);
  let accepted = 0;
  if (Array.isArray(result) && result.length === phones.length) {
    for (const [index, entry] of result.entries()) {
      if (!object(entry)) continue;
      const ticket: Ticket = entry;
      const registration = phones[index].id;
      if (
        ticket.status === "error" &&
        ticket.details?.error === "DeviceNotRegistered"
      ) {
        await invalidate(db, registration);
      } else if (
        ticket.status === "ok" &&
        typeof ticket.id === "string" &&
        /^[\w-]{1,128}$/.test(ticket.id)
      ) {
        accepted++;
        await db.run({
          sql: "INSERT OR IGNORE INTO tickets VALUES(?,?,?,?)",
          params: [ticket.id, registration, now, now + checkDelay],
        });
      }
    }
  }
  if (!dismiss) {
    if (accepted) await acknowledge(db, id);
    await db.run({
      sql: "UPDATE settings SET lastPush=?",
      params: [accepted ? "accepted" : "failed"],
    });
  }
  return accepted;
}

export async function worker(ctx: PluginContext) {
  const now = Date.now();
  const { db } = ctx;
  // Even a write that changes zero rows advances the Core event cursor.
  // Keep an idle worker read-only, including on computers without phones.
  const expired = await db.get({
    sql: `SELECT 1 AS expired WHERE EXISTS (SELECT 1 FROM clients WHERE seen<?)
      OR EXISTS (SELECT 1 FROM heads WHERE stamp<?)
      OR EXISTS (SELECT 1 FROM notices WHERE due<? OR (kind='test' AND due<?))
      OR EXISTS (SELECT 1 FROM tickets WHERE sent<?)`,
    params: [now - 120_000, now - day, now - day, now - 60_000, now - day],
  });
  if (expired)
    await db.batch({
      statements: [
        { sql: "DELETE FROM clients WHERE seen<?", params: [now - 120_000] },
        { sql: "DELETE FROM heads WHERE stamp<?", params: [now - day] },
        {
          sql: "DELETE FROM notices WHERE due<? OR (kind='test' AND due<?)",
          params: [now - day, now - 60_000],
        },
        { sql: "DELETE FROM tickets WHERE sent<?", params: [now - day] },
      ],
    });
  if (
    !(await preferences(db)).settings.mobileEnabled ||
    !(await db.get({ sql: "SELECT 1 AS available FROM devices LIMIT 1" }))
  )
    return { accepted: 0 };
  await scan(ctx, now);
  const items = (await pending(db, now))
    .filter((row) => !row.mobile && (row.mask & channels.mobile) !== 0)
    .sort((a, b) => releaseAt(a, "mobile") - releaseAt(b, "mobile"));
  let accepted = 0;
  // Stay below the eight-request job limit, reserving room for dismissals
  // and a receipt sweep. Other work drains on subsequent ticks.
  for (const row of items.slice(0, 4)) {
    if (releaseAt(row, "mobile") > now) {
      await schedule(ctx, row);
      break;
    }
    accepted += await deliver(ctx, row, false, now);
  }
  const closed = await db.all<Pending>({
    sql: `SELECT id,chatId,nodeId,kind,due,target,mobile,ack,first,mask FROM notices n
      WHERE closed IS NOT NULL AND mobile=1 AND chatId<>''
      AND NOT EXISTS(SELECT 1 FROM notices o WHERE o.chatId=n.chatId AND o.closed IS NULL)
      ORDER BY closed DESC LIMIT 2`,
  });
  for (const row of closed) await deliver(ctx, row, true, now);
  await receipts(ctx, now);
  return { accepted };
}
