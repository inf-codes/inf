// Server-only adapter for an authorized, reference-compatible Dots service.
// Keep the upstream paths here. No caller-supplied path, headers or query.
import { createHash } from "node:crypto";
import { type Account, validBase } from "../account.ts";
import { connectChatGPT } from "../mcp/connector";
import {
  type Address,
  appearance,
  type Dot,
  type Entry,
  identifier,
  isDirectory,
  isEntry,
  type Operation,
  record,
  roomId,
} from "../protocol.ts";
import { voice } from "./voice.ts";

export type { Account };
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export class Denied extends Error {}
export class Changed extends Error {}

function verify(data: unknown, account: string) {
  if (!record(data)) throw new Denied();
  const accounts = data.accounts;
  let found: unknown;
  if (Array.isArray(accounts)) {
    const matches = accounts.filter(
      (item) => record(item) && item.id === account,
    );
    if (matches.length === 1) found = matches[0];
  } else if (record(accounts) && Object.hasOwn(accounts, account)) {
    const item = accounts[account];
    if (
      record(item) &&
      record(item.account) &&
      item.account.account_id === account &&
      item.can_access_with_session !== false &&
      Array.isArray(data.account_ordering) &&
      data.account_ordering.includes(account)
    )
      found = item.account;
  }
  if (
    !record(found) ||
    found.structure !== "personal" ||
    found.is_deactivated ||
    found.can_access_with_session === false ||
    found.is_fedramp_compliant_workspace ||
    found.workspace_backend_origin === "https://gov.chatgpt.com"
  )
    throw new Denied();
}
function personal(item: unknown): Dot | null {
  if (
    !record(item) ||
    !identifier(item.id) ||
    !roomId(item.messaging_room_id) ||
    (item.scope ?? "personal") !== "personal" ||
    item.created_by_me === false ||
    item.status === "deleting" ||
    typeof item.display_name !== "string" ||
    !item.display_name.trim() ||
    (item.is_paused != null && typeof item.is_paused !== "boolean")
  )
    return null;
  return {
    id: item.id,
    name: item.display_name.trim().slice(0, 128),
    room: item.messaging_room_id,
    paused: item.is_paused === true,
    appearance: record(item.avatar_manifest)
      ? appearance(item.avatar_manifest.appearance)
      : undefined,
  };
}

function memberId(data: unknown, address: Address, user: string) {
  if (
    !record(data) ||
    data.id !== address.room ||
    data.aeon_id !== address.dot ||
    data.membership_status !== "active" ||
    !Array.isArray(data.members) ||
    data.members.length !== 2 ||
    !data.members.some(
      (item) =>
        record(item) && item.account_user_id === user && item.aeon_id == null,
    )
  )
    throw new Changed();
  const dot = data.members.find(
    (item) => record(item) && item.aeon_id === address.dot,
  );
  if (!identifier(dot?.account_user_id) || dot.account_user_id === user)
    throw new Changed();
  return dot.account_user_id as string;
}

// Return only complete text entries owned by the two room participants.
function messages(data: unknown, user: string, member: string): Entry[] {
  if (!record(data) || !Array.isArray(data.items) || data.items.length > 20)
    throw Error();
  const items = new Map<string, Entry>();
  for (const raw of data.items) {
    if (
      !record(raw) ||
      raw.role !== "user" ||
      raw.deleted_at ||
      !identifier(raw.id) ||
      (raw.account_user_id !== user && raw.account_user_id !== member) ||
      typeof raw.created_at !== "string"
    )
      continue;
    const text =
      record(raw.content) &&
      typeof raw.content.text === "string" &&
      !(record(raw.generation) && raw.generation.status === "in_progress")
        ? raw.content.text.trim()
        : "";
    const item = {
      id: raw.id,
      mine: raw.account_user_id === user,
      text,
      at: Date.parse(raw.created_at),
    };
    if (isEntry(item)) items.set(item.id, item);
  }
  return [...items.values()].sort((a, b) => a.at - b.at);
}

async function json(response: Response) {
  if (response.status === 401 || response.status === 403) throw new Denied();
  if (!response.ok || !response.body) throw Error();
  const reader = response.body.getReader();
  const bytes = new TextDecoder();
  let length = 0;
  let value = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > 1024 * 1024) throw Error();
      value += bytes.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  const data: unknown = JSON.parse(value + bytes.decode());
  if (!record(data)) throw Error();
  return data;
}

export function dots(
  { base, access, user, account }: Account,
  transport: Transport,
  open?: (url: string) => boolean,
) {
  if (
    !validBase(base) ||
    !identifier(account) ||
    !identifier(user) ||
    !/^\S+$/.test(access)
  )
    throw Error("Invalid Dots gateway account configuration.");
  const owner = createHash("sha256")
    .update(JSON.stringify([base, account, user]))
    .digest("hex");
  return async (op: Operation, signal: AbortSignal) => {
    if (op.op !== "directory" && op.owner !== owner) throw new Changed();
    async function raw(path: string, method: "GET" | "POST", body?: object) {
      signal.throwIfAborted();
      return transport(base + path, {
        method,
        redirect: "error",
        credentials: "omit",
        signal,
        headers: {
          Authorization: `Bearer ${access}`,
          "ChatGPT-Account-Id": account,
          ...(body && { "Content-Type": "application/json" }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    }
    async function call(path: string, body?: object) {
      return json(await raw(path, body ? "POST" : "GET", body));
    }
    verify(await call("wham/accounts/check"), account);
    if (op.op === "directory") {
      const dots: Dot[] = [];
      const cursors = new Set<string>();
      let path = "tbo?limit=25&include_room_preview=false";
      while (true) {
        const page = await call(path);
        if (!Array.isArray(page.items)) throw Error();
        for (const row of page.items) {
          const dot = personal(row);
          if (dot) dots.push(dot);
        }
        if (!page.cursor) break;
        if (
          typeof page.cursor !== "string" ||
          page.cursor.length > 1024 ||
          cursors.has(page.cursor) ||
          cursors.size >= 3
        )
          throw Error();
        cursors.add(page.cursor);
        path =
          "tbo?limit=25&include_room_preview=false&cursor=" +
          encodeURIComponent(page.cursor);
      }
      const result = { owner, dots };
      if (!isDirectory(result)) throw Error();
      return result;
    }
    const profile = await call(`tbo/${op.dot}`);
    const dot = personal(profile);
    if (
      !dot ||
      dot.id !== op.dot ||
      dot.room !== op.room ||
      (dot.paused &&
        op.op !== "history" &&
        !(op.op === "voice" && op.action === "stop"))
    )
      throw new Changed();
    const room = `messaging/rooms/${op.room}`;
    const member = memberId(await call(room), op, user);
    if (op.op === "connector") {
      if (!open || base !== "https://chatgpt.com/backend-api/")
        throw new Denied();
      return connectChatGPT(call, open, op.pairing);
    }
    if (op.op === "voice") {
      return voice(op, profile.active_root_thread_id, (path, body) =>
        raw(`tbo/${op.dot}/voice/calls${path}`, "POST", body),
      );
    }
    if (op.op === "history") {
      return {
        items: messages(await call(`${room}/messages?limit=20`), user, member),
        ...(dot.appearance && { appearance: dot.appearance }),
      };
    }
    const ack = await call(`${room}/messages`, {
      content: { text: op.text, attachments: [] },
      request_id: op.request,
      idempotency_token: op.request,
    });
    if (
      !identifier(ack.id) ||
      ack.request_id !== op.request ||
      ack.account_user_id !== user ||
      ack.role !== "user" ||
      ack.deleted_at
    )
      throw Error();
    return { id: ack.id, request: op.request };
  };
}
