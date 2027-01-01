import { afterEach, expect, test } from "bun:test";
import type { Input } from "@inf.codes/plugin-sdk/server";
import dispatch from "../server";

const host = globalThis as {
  __infCall?: (method: string, raw: string) => string;
};
const original = host.__infCall;
afterEach(() => {
  host.__infCall = original;
});
const read = { action: "read", app: "Calculator" };
const click = {
  ...read,
  action: "click",
  title: "Basic",
  pid: 7,
  windowId: 5,
  role: "AXButton",
  label: "Add",
};
const win = {
  app_name: read.app,
  title: click.title,
  pid: 7,
  window_id: 5,
  is_on_screen: true,
};
const button = { role: "AXButton", label: "Add", element_token: "sabbaffaa:3" };
function invoke(args: Input, providerId = "agent") {
  return dispatch("tool.run", {
    chatId: "chat",
    providerId,
    turnId: "turn",
    callId: "id",
    fallback: false,
    arguments: args,
  });
}

function fixture() {
  const calls: string[] = [];
  let row: unknown = null;
  let frame: Input = {};
  const state = {
    session: "first",
    secure: false,
    windows: [win],
    elements: [button] as Input[],
    changed: false,
    stale: false,
    badId: false,
    calls,
  };
  host.__infCall = (method, raw) => {
    const params = JSON.parse(raw);
    const ok = (value: unknown) => JSON.stringify({ ok: true, value });
    switch (method) {
      case "values.get":
        return ok(row);
      case "values.set":
        row = { value: params.value, revision: params.expectedRevision + 1 };
        return ok(row);
      case "runtime.sessionId":
        return ok(state.session);
      case "turn.ask":
        calls.push(method);
        return ok("Allow app in this chat");
      case "process.spawn":
        calls.push(method);
        return ok({ id: "driver" });
      case "process.stop":
        calls.push(method);
        return ok(null);
      case "process.read":
        return ok(frame);
      case "process.write": {
        const message = params.message;
        const name = message.params?.name;
        calls.push(name ?? message.method);
        const tools = [
          "check_permissions",
          "list_windows",
          "get_window_state",
          "click",
          "type_text",
        ];
        const data: Record<string, Input> = {
          check_permissions: {
            accessibility: true,
            screen_recording: true,
            secure_event_input_enabled: state.secure,
          },
          list_windows: { windows: state.windows },
          get_window_state: { ...win, elements: state.elements },
          click: state.stale
            ? { effect: "refused", refusal: "private" }
            : { effect: "confirmed", verified: true },
        };
        if (name === "get_window_state" && state.changed)
          state.windows = [{ ...win, title: "Changed" }];
        const result =
          message.method === "initialize"
            ? {
                protocolVersion: "2025-06-18",
                serverInfo: { name: "cua-driver" },
              }
            : message.method === "tools/list"
              ? {
                  tools: tools.map((name) => ({
                    name,
                    inputSchema: { type: "object" },
                  })),
                }
              : { structuredContent: data[name] };
        frame = { jsonrpc: "2.0", id: state.badId ? -1 : message.id, result };
        return ok(null);
      }
      default:
        throw Error(method);
    }
  };
  return state;
}

test("repeated reads use the same approval, scoped to provider, PID and activation", async () => {
  const state = fixture();
  await invoke(read);
  await invoke(read);
  expect(state.calls.filter((c) => c === "turn.ask")).toHaveLength(1);
  await expect(invoke(click, "another")).rejects.toMatchObject({
    code: "read_required",
  });
  state.session = "next";
  await expect(invoke(click)).rejects.toMatchObject({ code: "read_required" });
  await invoke(read);
  expect(state.calls.filter((c) => c === "turn.ask")).toHaveLength(2);
});

test("only windows from the requested app reach the approved chat", async () => {
  const state = fixture();
  state.windows.push(
    { ...win, title: "Other", window_id: 8 },
    { ...win, app_name: "Other", title: "Private", pid: 42 },
  );
  expect(await invoke(read)).toEqual({
    windows: [
      { app: "Calculator", pid: 7, title: "Basic", windowId: 5 },
      { app: "Calculator", pid: 7, title: "Other", windowId: 8 },
    ],
  });
  expect(state.calls).not.toContain("get_window_state");
});

test("ambiguous, stale, protected and web controls receive no input", async () => {
  const state = fixture();
  await invoke(read);
  for (const rows of [
    [button, button],
    [{ ...button, enabled: false }],
    [{ ...button, is_password: true }],
    [{ ...button, in_web_content: true }],
    [{ ...button, element_token: "invalid" }],
  ]) {
    state.elements = rows;
    await expect(invoke(click)).rejects.toMatchObject({
      code: "control_unavailable",
    });
  }
  state.elements = [button];
  state.changed = true;
  await expect(invoke(click)).rejects.toMatchObject({
    code: "window_unavailable",
  });
  expect(state.calls).not.toContain("click");
});

test("unconfirmed input is never replayed", async () => {
  const state = fixture();
  await invoke(read);
  state.stale = true;
  await expect(invoke(click)).rejects.toMatchObject({
    code: "input_unconfirmed",
  });
  expect(state.calls.filter((c) => c === "click")).toHaveLength(1);
  expect(state.calls.at(-1)).toBe("process.stop");
});

test("fail closed before reading the tree on mismatched frames or Secure Input", async () => {
  const state = fixture();
  state.badId = true;
  await expect(invoke(read)).rejects.toMatchObject({ code: "driver_protocol" });
  state.badId = false;
  state.secure = true;
  await expect(invoke(read)).rejects.toMatchObject({
    code: "driver_permissions",
  });
  expect(state.calls).not.toContain("get_window_state");
  expect(state.calls.filter((c) => c === "process.stop")).toHaveLength(2);
});

test("restricted surfaces, arbitrary commands and multiline text never launch Cua", async () => {
  const state = fixture();
  for (const args of [
    { ...read, app: "Terminal" },
    { ...read, action: "run_steps" },
    { ...click, action: "type", role: "AXTextField", text: "send\n" },
  ])
    await expect(invoke(args)).rejects.toMatchObject({
      code: "invalid_params",
    });
  expect(state.calls).toEqual([]);
});
