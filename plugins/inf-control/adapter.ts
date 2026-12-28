// The shipped bridge gets an isolated environment and synthetic agent
// executables. No connection settings, provider keys or shell are forwarded.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const worker = resolve(
  import.meta.dir,
  "../providers/bridge/dist/inf-codes-provider",
);
const home = process.env.TEST_INF_ADAPTER ?? process.argv[3];
assert.equal(dirname(dirname(home)), realpathSync("/tmp"));
assert.match(basename(dirname(home)), /^inf-[0-9a-f]{12}$/);
assert.equal(basename(home), "adapter");

const trace = (value: string) =>
  appendFileSync(join(home, "trace"), `${value} `);
const send = (value: object) => console.log(JSON.stringify(value));
const rpc = (value: object) => send({ jsonrpc: "2.0", ...value });
const renameCommand = (title: string) => ({
  action: "rename",
  chat: "current",
  title,
});

type Tool = {
  name: string;
  inputSchema: {
    properties: { final?: { type: string } };
    required?: string[];
  };
};

function assertReportSchema(tools: Tool[]) {
  const tool = tools.find((entry) => entry.name === "inf_control");
  assert.equal(tool?.inputSchema.properties.final?.type, "boolean");
  assert(!tool?.inputSchema.required?.includes("final"));
}

function fallback(context: unknown, command: object) {
  const marker = JSON.stringify(context).match(
    /INF_CONTROL [0-9a-f]{32} /,
  )?.[0];
  assert(marker, "Expected a single-use fallback in the current turn");
  return marker + JSON.stringify(command);
}

const lines = process.env.TEST_INF_ADAPTER
  ? createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  : undefined;
async function read() {
  if (!lines) throw Error("not a test peer");
  const { value } = await lines.next();
  if (!value) throw Error("missing input");
  const row = JSON.parse(value);
  trace(String(row.method ?? row.type ?? "reply"));
  return row;
}

const session = "4fa5316a-0811-4de5-9d1c-0752de377ea1";
const turn = crypto.randomUUID();

async function codex() {
  let advertised = false;
  let resumed = false;
  let instructions = "";
  while (true) {
    const row = await read();
    if (row.id === undefined) continue;
    const { id, method, params } = row;
    if (method === "initialize")
      rpc({ id, result: { userAgent: "fixture/0.165.0" } });
    else if (method === "config/read")
      rpc({
        id,
        result: { config: { features: { apps: false }, model: "test" } },
      });
    else if (method === "model/list")
      rpc({
        id,
        result: {
          data: [
            { model: "test", id: "test", displayName: "Test", isDefault: true },
          ],
          nextCursor: null,
        },
      });
    else if (method === "thread/start" || method === "thread/resume") {
      instructions = params.developerInstructions ?? "";
      advertised =
        params.dynamicTools?.some(
          (tool: { name: string }) => tool.name === "inf_control",
        ) ?? false;
      if (advertised) assertReportSchema(params.dynamicTools);
      resumed = method === "thread/resume";
      if (resumed) assert.equal(params.threadId, session);
      rpc({
        id,
        result: {
          thread: { id: session, turns: [], cwd: process.cwd() },
          model: "test",
          modelProvider: "test",
          cwd: process.cwd(),
        },
      });
    } else if (method === "turn/start") {
      rpc({
        id,
        result: {
          turn: { id: turn, items: [], status: "inProgress", error: null },
        },
      });
      rpc({
        method: "turn/started",
        params: {
          threadId: session,
          turn: { id: turn, items: [], status: "inProgress", error: null },
        },
      });
      const title = params.input.at(-1)?.text;
      let text = "Done";
      const context: string | undefined = resumed
        ? params.additionalContext?.inf_scheduling?.value
        : instructions;
      const dispatch = title === "Assign tool" || title === "Assign fallback";
      const report = title === "Worker tool" || title === "Worker fallback";
      if (report) assert(context?.includes("final=true"));
      if (title === "Before update") {
        assert(!advertised && !resumed);
      } else if (title === "Result tool" || title === "Result fallback") {
        assert(
          resumed &&
            context?.includes("worker marked this as its final report"),
        );
        text = "Report received";
      } else if (title === "Old catalog" || title === "Worker fallback") {
        // Simulate a client that cannot see the newly offered tool.
        assert.equal(resumed, title === "Old catalog");
        text = fallback(
          context,
          report
            ? { action: "reply", message: "Result fallback", final: true }
            : renameCommand(title),
        );
      } else {
        assert(advertised);
        assert.equal(resumed, title === "Resumed");
        const worker =
          title === "Assign tool" ? "Worker tool" : "Worker fallback";
        const command = dispatch
          ? { action: "start", title: worker, message: worker }
          : report
            ? { action: "reply", message: "Result tool", final: true }
            : renameCommand(title);
        rpc({
          id: 900,
          method: "item/tool/call",
          params: {
            threadId: session,
            turnId: turn,
            tool: "inf_control",
            callId: "call-1",
            arguments: command,
          },
        });
        // The adapter can ask for its background model catalog concurrently.
        let result = await read();
        while (result.method) {
          rpc({
            id: result.id,
            result:
              result.method === "config/read"
                ? { config: { model: "test" } }
                : {},
          });
          result = await read();
        }
        assert.equal(result.id, 900);
        assert(result.result?.success);
        const receipt = JSON.parse(result.result.contentItems[0].text);
        if (dispatch || report) {
          assert.equal(receipt.status, "accepted");
          assert(receipt.taskId);
        } else assert.equal(receipt.chat.title, title);
        assert(receipt.chat.id);
      }
      const item = {
        type: "agentMessage",
        id: "message",
        text,
        phase: "final_answer",
      };
      rpc({
        method: "item/started",
        params: {
          threadId: session,
          turnId: turn,
          item: { ...item, text: "" },
        },
      });
      rpc({
        method: "item/agentMessage/delta",
        params: {
          threadId: session,
          turnId: turn,
          itemId: "message",
          delta: text,
        },
      });
      rpc({
        method: "item/completed",
        params: { threadId: session, turnId: turn, item },
      });
      rpc({
        method: "turn/completed",
        params: {
          threadId: session,
          turn: { id: turn, status: "completed", items: [item], error: null },
        },
      });
    } else rpc({ id, result: {} });
  }
}

type Request = (
  method: string,
  params: object,
) => Promise<Record<string, unknown>>;
async function rename(request: Request, title: string) {
  const listing = await request("tools/list", {});
  assert(Array.isArray(listing?.tools));
  assertReportSchema(listing.tools);
  const result = await request("tools/call", {
    name: "inf_control",
    arguments: renameCommand(title),
  });
  assert(result && !result.isError && Array.isArray(result.content));
  assert(JSON.stringify(result.content).includes(title));
}

type Mcp = {
  name: string;
  args: string[];
  command: string;
  env: { name: string; value: string }[];
};
async function stdio(server: Mcp, title: string) {
  if (
    server?.command !== worker ||
    server.args.length !== 2 ||
    !server.args[0].startsWith("/$bunfs/") ||
    server.args[1] !== "--mcp-stdio"
  ) {
    throw Error("Unexpected MCP helper");
  }
  const child = spawn(worker, server.args, {
    env: {
      HOME: home,
      TMPDIR: home,
      PATH: "",
      ...Object.fromEntries(
        server.env
          .filter(({ name }) => name.startsWith("BB_"))
          .map(({ name, value }) => [name, value]),
      ),
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const incoming = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let next = 1;
  const send = (data: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...data })}\n`);
  const request: Request = async (method, params) => {
    const id = next++;
    trace(method);
    send({ id, method, params });
    const { value } = await incoming.next();
    if (!value) throw Error("missing-mcp-response");
    const response = JSON.parse(value);
    if (response.id !== id || response.error) throw Error("mcp-error");
    return response.result;
  };
  try {
    await request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "synthetic", version: "1.0.0" },
    });
    send({ method: "notifications/initialized" });
    await rename(request, title);
  } finally {
    child.stdin.end();
  }
}

async function acp() {
  let server: Mcp | undefined;
  let resumed = false;
  while (true) {
    const { id, method, params } = await read();
    if (id === undefined) continue;
    if (method === "initialize")
      rpc({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
        },
      });
    else if (method === "session/new" || method === "session/load") {
      resumed = method === "session/load";
      if (resumed) assert.equal(params.sessionId, session);
      server = params.mcpServers?.find(
        (item: Mcp) => item.name === "bb-bridge",
      );
      assert(server);
      rpc({ id, result: { sessionId: session } });
    } else if (method === "session/prompt") {
      assert(server);
      const title = params.prompt.at(-1)?.text;
      let text = "Done";
      if (title === "Old catalog" && resumed)
        text = fallback(params.prompt, renameCommand(title));
      else {
        assert.equal(title, resumed ? "Resumed" : "Renamed");
        await stdio(server, title);
      }
      rpc({
        method: "session/update",
        params: {
          sessionId: session,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
      rpc({ id, result: { stopReason: "end_turn" } });
    } else rpc({ id, result: {} });
  }
}

async function claude() {
  let id = 0;
  let instructions = "";
  const request: Request = async (method, params) => {
    const message = { jsonrpc: "2.0", id: ++id, method, params };
    trace(method);
    console.log(
      JSON.stringify({
        type: "control_request",
        request_id: `peer-${id}`,
        request: { subtype: "mcp_message", server_name: "bb-bridge", message },
      }),
    );
    const answer = await read();
    const reply = answer.response?.response?.mcp_response;
    assert(reply?.result);
    return reply.result;
  };
  while (true) {
    const row = await read();
    if (row.type === "control_request") {
      if (row.request.subtype === "initialize") {
        instructions = row.request.appendSystemPrompt;
        assert(row.request.sdkMcpServers.includes("bb-bridge"));
      }
      console.log(
        JSON.stringify({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: row.request_id,
            response: {},
          },
        }),
      );
    } else if (row.type === "user") {
      const input = row.message.content;
      const title = typeof input === "string" ? input : input.at(-1)?.text;
      const state = join(home, "claude-session");
      const resumed = existsSync(state);
      const flag = resumed ? "--resume=" : "--session-id=";
      const id = process.argv
        .find((arg) => arg.startsWith(flag))
        ?.slice(flag.length);
      assert(id && /^[a-f0-9-]{36}$/.test(id));
      if (resumed) assert.equal(id, await Bun.file(state).text());
      else writeFileSync(state, id, { mode: 0o600, flag: "wx" });
      let result = "Done";
      if (title === "Old catalog" && resumed)
        result = fallback(instructions, renameCommand(title));
      else {
        assert.equal(title, resumed ? "Resumed" : "Renamed");
        await rename(request, title);
      }
      send({
        type: "assistant",
        session_id: id,
        uuid: crypto.randomUUID(),
        parent_tool_use_id: null,
        message: {
          id: "msg_synthetic",
          role: "assistant",
          type: "message",
          model: "test",
          content: [{ type: "text", text: result }],
          stop_reason: "end_turn",
        },
      });
      console.log(
        JSON.stringify({
          type: "result",
          subtype: "success",
          session_id: id,
          result,
          is_error: false,
          num_turns: 1,
        }),
      );
    }
  }
}

async function pi() {
  const path = process.env.BB_PI_BRIDGE_CHANNEL;
  const token = process.env.BB_PI_BRIDGE_CHANNEL_TOKEN;
  const definitions = process.env.PI_BB_TOOLS_FILE;
  if (
    !path?.startsWith(`${home}/`) ||
    !token ||
    !definitions?.startsWith(`${home}/`)
  ) {
    throw Error("Expected an isolated extension channel");
  }
  const tools = await Bun.file(definitions).json();
  assertReportSchema(tools);
  const index = process.argv.indexOf("--session");
  const file = process.argv[index + 1];
  if (index < 0 || !file.startsWith(`${home}/`))
    throw Error("unexpected-session");
  const resumed = existsSync(file);
  if (!resumed)
    await Bun.write(
      file,
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: session,
        timestamp: new Date().toISOString(),
        cwd: process.cwd(),
      })}\n`,
    );
  const socket = connect(path);
  socket.write(`${token}\n`);
  const write = (msg: object) => socket.write(`${JSON.stringify(msg)}\n`);
  const event = (msg: object) => console.log(JSON.stringify(msg));
  const ready = Promise.withResolvers<boolean>();
  const extension = createInterface({ input: socket });
  extension.on("line", (line) => {
    const row = JSON.parse(line);
    trace(row.method ?? row.kind);
    if (row.kind === "request")
      write({
        kind: "reply",
        id: row.id,
        result:
          row.method === "leaf" ? { leafId: null } : { scopedModelIds: [] },
      });
    else if (row.kind === "tool-result") ready.resolve(row.isError === false);
  });
  write({ kind: "ready", agentSettled: false });
  while (true) {
    const row = await read();
    const data = {
      sessionId: session,
      sessionFile: file,
      model: { provider: "fixture", id: "test", name: "Test" },
      isStreaming: false,
    };
    event({
      type: "response",
      id: row.id,
      command: row.type,
      success: true,
      data: row.type === "get_state" ? data : {},
    });
    if (row.type !== "prompt") continue;
    event({ type: "agent_start" });
    write({ kind: "agent-start", runId: 1 });
    let text = "Done";
    if (resumed && row.message.endsWith("Old catalog")) {
      const flag = process.argv.indexOf("--append-system-prompt");
      assert(flag >= 0);
      const prompt = realpathSync(process.argv[flag + 1]);
      assert(prompt.startsWith(`${home}/`));
      assert.match(basename(prompt), /^pi-append-[a-zA-Z0-9-]+\.md$/);
      text = fallback(
        await Bun.file(prompt).text(),
        renameCommand("Old catalog"),
      );
    } else {
      const title = resumed ? "Resumed" : "Renamed";
      assert(row.message.endsWith(title));
      write({
        kind: "tool-call",
        id: "test-call",
        toolName: "inf_control",
        arguments: renameCommand(title),
      });
      assert(await ready.promise);
    }
    const message = {
      role: "assistant",
      content: [{ type: "text", text }],
      model: "test",
      provider: "fixture",
      timestamp: Date.now(),
      stopReason: "stop",
    };
    event({ type: "message_end", message });
    write({ kind: "agent-end-leaf", leafId: null });
    event({ type: "agent_end", messages: [message] });
  }
}

export async function peer(id: string) {
  trace("cli");
  if (id === "codex") await codex();
  else if (id === "claude-code") await claude();
  else if (id.startsWith("acp-")) await acp();
  else if (id === "pi") await pi();
}

async function run(id: string) {
  if (!existsSync(worker)) throw Error("Build the production worker first");
  const bin = join(home, "synthetic");
  if (!existsSync(bin)) {
    writeFileSync(
      bin,
      `#!${process.execPath}\nimport { peer } from ${JSON.stringify(import.meta.path)}; await peer(${JSON.stringify(id)});\n`,
      { mode: 0o700, flag: "wx" },
    );
  }
  trace("launch");
  const child = Bun.spawn([worker, id, home], {
    env: {
      HOME: home,
      USERPROFILE: home,
      TMPDIR: home,
      TEST_INF_ADAPTER: home,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      XDG_STATE_HOME: home,
      XDG_CACHE_HOME: home,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      PATH: dirname(process.execPath),
      BB_CODEX_BRIDGE_APP_SERVER_COMMAND: bin,
      BB_CLAUDE_CODE_EXECUTABLE: bin,
      BB_PI_BRIDGE_COMMAND: bin,
      BB_PI_BRIDGE_READINESS_TIMEOUT_MS: "2000",
    },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "ignore",
  });
  const timeout = setTimeout(() => child.kill(), 10000);
  const exit = await child.exited;
  clearTimeout(timeout);
  process.exit(exit);
}

if (import.meta.main) {
  if (process.env.TEST_INF_ADAPTER) await peer(process.argv[2]);
  else await run(process.argv[2]);
}
