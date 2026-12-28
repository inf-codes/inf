// A local protocol peer. Only explicit test scenarios are handled. Never
// execute a prompt or use a credential, a network connection or an account.
import { createInterface } from "node:readline";

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const protocol = process.argv[2];
const direct = protocol === "codex";
const claude = protocol === "claude";
const acp = protocol === "acp";
const session = "fixture";
const active = "active";

async function next() {
  const { value } = await lines.next();
  if (!value) throw new Error("Missing Inf request");
  return JSON.parse(value);
}

function write(value: unknown) {
  console.log(JSON.stringify(value));
}

function delta(...deltas: unknown[]) {
  write({ method: "thread/delta", params: { deltas } });
}

async function begin() {
  const init = await next();
  if (claude) {
    write({
      type: "control_response",
      response: { request_id: "1", subtype: "success", response: {} },
    });
    return { open: null, start: await next() };
  }
  write({
    id: init.id,
    result: direct
      ? {}
      : acp
        ? {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
          }
        : { protocolVersion: 2, capabilities: { grammarVersions: [3, 3] } },
  });
  if (direct) await next();
  const open = await next();
  if (acp) {
    write({
      id: open.id,
      result: {
        sessionId: session,
        models: {
          currentModelId: "test",
          availableModels: [{ modelId: "test", name: "Test" }],
        },
      },
    });
    return { open, start: await next() };
  }
  if (!["thread/start", "thread/resume"].includes(open.method))
    throw new Error("Unexpected request");
  write({
    id: open.id,
    result: direct
      ? { thread: { id: session } }
      : { providerThreadId: session },
  });
  const start = await next();
  if (start.method !== "turn/start") throw new Error("Missing turn");
  if (direct) write({ id: start.id, result: { turn: { id: active } } });
  else delta({ kind: "turn.open", providerTurnId: active });
  return { open, start };
}
const { open, start } = await begin();
const wire = JSON.stringify([open, start]);
const input =
  start.params?.input ?? start.params?.prompt ?? start.message?.content;
const text = typeof input === "string" ? input : input.at(-1)?.text;
if (typeof text !== "string") throw new Error("Missing input");
const tools = (open?.params.dynamicTools ?? []).map(
  (tool: { name: string }) => tool.name,
);
let sequence = 20;
async function call(args: unknown, overrides: Record<string, unknown> = {}) {
  const id = ++sequence;
  write({
    id,
    method: "item/tool/call",
    params: {
      threadId: direct ? session : open.params.threadId,
      providerThreadId: session,
      turnId: active,
      tool: "inf_control",
      callId: `tool-${id}`,
      arguments: args,
      ...overrides,
    },
  });
  const reply = await next();
  if (reply.id !== id) throw new Error("Mismatched reply");
  const result = reply.result;
  const body = result.contentItems?.[0]?.text;
  return result.success ? JSON.parse(body) : { error: body ?? "rejected" };
}

function finish(answer: string) {
  if (claude)
    write({
      type: "result",
      subtype: "success",
      session_id: session,
      result: answer,
    });
  else if (acp) {
    write({
      method: "session/update",
      params: {
        sessionId: session,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: answer },
        },
      },
    });
    write({ id: start.id, result: { stopReason: "end_turn" } });
  } else if (direct) {
    write({
      method: "item/agentMessage/delta",
      params: {
        threadId: session,
        turnId: active,
        itemId: "message",
        delta: answer,
      },
    });
    write({
      method: "turn/completed",
      params: { threadId: session, turn: { id: active, status: "completed" } },
    });
  } else
    delta(
      { kind: "item.textDelta", channel: "agentMessage", text: answer },
      { kind: "turn.boundary", status: "completed" },
    );
}

async function respond() {
  if (text.startsWith("test:")) {
    const scenario = JSON.parse(text.slice(5));
    const marker = wire.match(/INF_CONTROL [a-f0-9]+ /)?.[0];
    if (scenario.fallback) {
      if (!marker) return "No fallback";
      return (
        (scenario.before ?? "") +
        marker +
        JSON.stringify(scenario.fallback) +
        (scenario.after ?? "")
      );
    }
    if (scenario.beforeCalls) await Bun.sleep(scenario.beforeCalls);
    const replies = [];
    for (const cmd of scenario.commands ?? [])
      replies.push(await call(cmd, scenario.overrides));
    if (scenario.failAfter) process.exit(1);
    if (scenario.wait) await Bun.sleep(scenario.wait);
    return JSON.stringify({
      tools,
      replies,
      resumed: open?.method === "thread/resume",
      marker: !!marker,
    });
  }
  if (text === "wait") {
    await next();
    return "stopped";
  }
  if (text === "fallback worker") {
    const marker = wire.match(/INF_CONTROL [a-f0-9]+ /)?.[0];
    if (!marker) throw new Error("Missing live instruction");
    return (
      marker + JSON.stringify({ action: "reply", message: "done fallback" })
    );
  }
  if (text.startsWith("cycle ")) {
    const n = Number(text.slice(6));
    if (n > 16) throw new Error("Unbounded cycle");
    const denied = await call({
      action: "start",
      title: "Unexpected",
      message: "cycle 0",
    });
    if (!denied.error) throw new Error("Nested delegation");
    const reply = { action: "reply", message: `cycle ${n + 1}` };
    const first = await call(reply);
    const retry = await call(reply);
    if (JSON.stringify(first) !== JSON.stringify(retry))
      throw new Error("Replay changed the result");
    return first.error ? "Limit reached" : "Sent";
  }
  if (text.startsWith("report ")) {
    if (
      tools.join(",") !== "inf_control" ||
      /"permissionMode":"(full|auto)"/.test(wire) ||
      process.env.INF_CODES_AGENT_RPC
    ) {
      throw new Error("Delegated turn inherited privileges");
    }
    const denied = await call({ action: "list" });
    if (!denied.error) throw new Error("Unrelated chats were exposed");
    const result = await call({
      action: "reply",
      message: `done ${text.slice(7)}`,
    });
    if (result.status !== "accepted") throw new Error("Report not accepted");
    return "Reported";
  }
  if (text.startsWith("done ")) return `Received ${text}`;
  if (text === "workspace")
    return process.cwd().split("/").at(-1) ?? "Missing workspace";
  return "Ready";
}

finish(await respond());
process.exit(0);
