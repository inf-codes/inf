import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import type { ServerWebSocket } from "bun";
import type { Outcome } from "../control/actions";
import { type Command, parseCommand } from "../control/commands";
import { instructions, toolList, tools } from "../control/tools";
import { record, uuid } from "../protocol";
import { verifyDevice } from "./device";
import { json, oauth, unauthorized } from "./oauth";
import { origin } from "./protocol";
import { type Store, store } from "./store";

type Pending = {
  id: string;
  resolve: (value: Outcome) => void;
  reject: () => void;
};
type Peer = {
  pending?: Pending;
  nonce?: string;
  device?: string;
  expires: number;
  linked: boolean;
};
type Socket = ServerWebSocket<Peer>;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const origins = new Set([
  "tauri://localhost",
  "https://tauri.localhost",
  "http://tauri.localhost",
]);
const rpcError = (id: unknown, code: number, message: string) =>
  json({ jsonrpc: "2.0", id, error: { code, message } });
const closed = () => new Response(null, { status: 403 });
const challenge = () => randomBytes(32).toString("base64url");
class RepeatedWrite extends Error {}

// There is no route from a request parameter to another client's socket.
// Reserve each write before dispatch, including writes whose replies are lost.
function invoke(
  db: Store,
  socket: Socket | undefined,
  command: Command,
  operation: string | undefined,
  signal: AbortSignal,
) {
  if (
    !socket?.data.linked ||
    !socket.data.device ||
    socket.data.pending ||
    socket.readyState !== 1 ||
    signal.aborted ||
    !parseCommand(command)
  )
    throw Error();
  if (operation && !db.reserve(socket.data.device, operation))
    throw new RepeatedWrite();
  const id = crypto.randomUUID();
  return new Promise<Outcome>((resolve, reject) => {
    const timeout = setTimeout(() => cancel(), 55000);
    const done = (result?: Outcome) => {
      if (socket.data.pending?.id !== id) return;
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      socket.data.pending = undefined;
      if (result) resolve(result);
      else {
        if (socket.readyState === 1)
          socket.send(JSON.stringify({ type: "cancel", id }));
        reject(Error());
      }
    };
    const cancel = () => done();
    socket.data.pending = { id, resolve: done, reject: cancel };
    signal.addEventListener("abort", cancel, { once: true });
    if (!socket.send(JSON.stringify({ type: "invoke", id, command }))) cancel();
  });
}

type Stats = {
  publicLists: number;
  authenticatedLists: number;
  deniedCalls: number;
  toolCalls: number;
};
async function dispatch(
  request: Request,
  resolve: () => string | undefined,
  peers: Map<string, Socket>,
  db: Store,
  stats: Stats,
) {
  if (request.method !== "POST" && !resolve()) return unauthorized();
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return new Response(null, { status: 415 });
  const body: unknown = await request.json().catch(() => null);
  const toolId =
    record(body) &&
    body.jsonrpc === "2.0" &&
    body.method === "tools/call" &&
    (typeof body.id === "string" ||
      (typeof body.id === "number" && Number.isSafeInteger(body.id)))
      ? body.id
      : undefined;
  const device = resolve();
  // ChatGPT discovers the catalog before linking the user's computer.
  // Never downgrade an explicitly supplied but invalid credential to anonymous.
  if (
    !device &&
    (request.headers.has("authorization") || toolId !== undefined)
  ) {
    if (toolId !== undefined) stats.deniedCalls++;
    return unauthorized(toolId);
  }
  if (
    !record(body) ||
    body.jsonrpc !== "2.0" ||
    typeof body.method !== "string"
  )
    return rpcError(null, -32600, "Invalid request");
  const { method, id, params = {} } = body;
  if (
    id === undefined &&
    (method === "notifications/initialized" ||
      (device && method.startsWith("notifications/")))
  )
    return new Response(null, { status: 202 });
  if ((typeof id !== "string" && !Number.isSafeInteger(id)) || !record(params))
    return rpcError(null, -32600, "Invalid request");
  const result = (value: unknown) =>
    json({ jsonrpc: "2.0", id, result: value });
  if (method === "initialize")
    return result({
      protocolVersion:
        typeof params.protocolVersion === "string" &&
        versions.includes(params.protocolVersion)
          ? params.protocolVersion
          : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: "inf", version: "1.2.0" },
      instructions,
    });
  if (method === "tools/list") {
    if (device) stats.authenticatedLists++;
    else stats.publicLists++;
    return result({ tools: toolList });
  }
  if (!device) return unauthorized(toolId);
  if (method === "ping") return result({});
  if (method !== "tools/call")
    return rpcError(id, -32601, "Unsupported method");
  stats.toolCalls++;
  try {
    const data = await tools(method, params, (command, operation) =>
      invoke(db, peers.get(device), command, operation, request.signal),
    );
    if (!db.active(device)) return unauthorized(toolId);
    return result(data);
  } catch (error) {
    const text =
      error instanceof RepeatedWrite
        ? "Inf already received this operationId. Check the existing chat or task. Do not retry."
        : !peers.get(device)?.data.linked
          ? "Inf is disconnected. Open Inf on the paired computer. Do not retry a write."
          : "Inf could not confirm the action. Check its arguments and target in Inf. Do not repeat a write.";
    return result({ isError: true, content: [{ type: "text", text }] });
  }
}

export function startBroker(port = 7768, path = ":memory:", now = Date.now) {
  const db = store(path, now);
  const connected = new Set<Socket>();
  const peers = new Map<string, Socket>();
  function expire(device: string) {
    const ws = peers.get(device);
    if (ws) {
      ws.data.linked = false;
      ws.data.pending?.reject();
      ws.send(JSON.stringify({ type: "expired" }));
      ws.close(1000);
    }
  }
  function link(device: string) {
    const ws = peers.get(device);
    if (!ws) return;
    ws.data.linked = true;
    ws.send(JSON.stringify({ type: "linked" }));
  }
  const auth = oauth(db, link, expire, now);
  const stats: Stats = {
    publicLists: 0,
    authenticatedLists: 0,
    deniedCalls: 0,
    toolCalls: 0,
  };
  const server = Bun.serve<Peer>({
    port,
    hostname: "127.0.0.1",
    maxRequestBodySize: 32768,
    idleTimeout: 65,
    error() {
      return json({ error: "unavailable" }, 503);
    },
    async fetch(request, server) {
      const url = new URL(request.url);
      const source = request.headers.get("origin");
      // In-memory counts only. There is deliberately no public proxy route.
      if (
        url.pathname === "/internal/stats" &&
        request.method === "GET" &&
        !source &&
        request.headers.get("host") === `127.0.0.1:${server.port}`
      ) {
        return json({ ...stats, ...auth.stats });
      }
      if (url.pathname === "/dots/healthz" && request.method === "GET") {
        return Response.json(
          { service: "inf-dots-mcp", version: 1 },
          {
            headers: {
              "Cache-Control": "no-store",
              Vary: "Origin",
              ...(source &&
                origins.has(source) && {
                  "Access-Control-Allow-Origin": source,
                }),
            },
          },
        );
      }
      if (url.pathname === "/dots/link") {
        if (
          request.method !== "GET" ||
          !source ||
          !origins.has(source) ||
          connected.size >= 4096
        )
          return closed();
        if (
          server.upgrade(request, {
            data: { linked: false, nonce: challenge(), expires: now() + 30000 },
          })
        )
          return;
        return new Response(null, { status: 426 });
      }
      if (url.pathname === "/dots/mcp") {
        if (source && source !== "https://chatgpt.com" && source !== origin)
          return closed();
        return dispatch(request, () => auth.resolve(request), peers, db, stats);
      }
      return auth.handle(request);
    },
    websocket: {
      data: {} as Peer,
      maxPayloadLength: 131072,
      idleTimeout: 90,
      sendPings: true,
      open(ws) {
        connected.add(ws);
        ws.send(JSON.stringify({ type: "challenge", nonce: ws.data.nonce }));
      },
      message(ws, message) {
        if (typeof message !== "string") return ws.close(1008);
        let frame: unknown;
        try {
          frame = JSON.parse(message);
        } catch {
          return ws.close(1008);
        }
        if (!record(frame)) return ws.close(1008);
        if (ws.data.nonce) {
          const nonce = ws.data.nonce;
          ws.data.nonce = undefined;
          if (now() >= ws.data.expires || !verifyDevice(nonce, frame))
            return ws.close(1008);
          const device = frame.key;
          if (!frame.resume && (db.active(device) || peers.has(device)))
            return ws.close(1008);
          if (frame.resume && !db.active(device)) {
            ws.send(JSON.stringify({ type: "expired" }));
            return ws.close(1000);
          }
          const old = peers.get(device);
          if (old && old !== ws) {
            old.data.pending?.reject();
            old.send(JSON.stringify({ type: "superseded" }));
            old.close(1000);
          }
          ws.data.device = device;
          peers.set(device, ws);
          if (frame.resume) link(device);
          else {
            ws.data.expires = now() + 300000;
            ws.send(JSON.stringify({ type: "pair", key: auth.pair(device) }));
          }
          return;
        }
        const device = ws.data.device;
        if (!device || peers.get(device) !== ws) return ws.close(1008);
        if (frame.type === "revoke") {
          auth.cancel(device);
          db.revoke(device);
          return expire(device);
        }
        if (!ws.data.linked || !db.active(device)) return ws.close(1008);
        const pending = ws.data.pending;
        if (!pending || !uuid(frame.id) || pending.id !== frame.id) return;
        if (
          frame.type === "result" &&
          record(frame.result) &&
          Array.isArray(frame.result.items)
        )
          pending.resolve(frame.result as Outcome);
        else pending.reject();
      },
      close(ws) {
        connected.delete(ws);
        ws.data.pending?.reject();
        const device = ws.data.device;
        if (device && peers.get(device) === ws) {
          peers.delete(device);
          auth.cancel(device);
        }
      },
    },
  });
  const timer = setInterval(() => {
    auth.sweep();
    for (const ws of connected) {
      if (!ws.data.linked && ws.data.expires <= now()) ws.close(1000);
      if (ws.data.linked && ws.data.device && !db.active(ws.data.device))
        expire(ws.data.device);
    }
  }, 15000);
  timer.unref();
  return {
    port: server.port,
    async stop() {
      clearInterval(timer);
      for (const ws of connected) ws.close(1001);
      await server.stop(true);
      db.close();
    },
  };
}

if (import.meta.main) {
  const file = process.env.INF_DOTS_MCP_DATABASE;
  if (!file || !isAbsolute(file))
    throw Error("Set INF_DOTS_MCP_DATABASE to an absolute database path");
  process.umask(0o077);
  const broker = startBroker(7768, file);
  process.once("SIGTERM", () => void broker.stop());
  process.once("SIGINT", () => void broker.stop());
}
