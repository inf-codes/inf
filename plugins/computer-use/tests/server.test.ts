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
  const rows = new Map<string, unknown>();
  let frame: Input = {};
  const state = {
    session: "first",
    secure: false,
    version: "0.91.1",
    degraded: false,
    missing: "",
    permission: undefined as Input | undefined,
    permissionArgs: [] as Input[],
    input: { effect: "confirmed", verified: true } as Input,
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
        return ok(rows.get(params.key) ?? null);
      case "values.set":
        rows.set(params.key, {
          value: params.value,
          revision: params.expectedRevision + 1,
        });
        return ok(rows.get(params.key));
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
        if (name === "check_permissions")
          state.permissionArgs.push(message.params.arguments);
        calls.push(name ?? message.method);
        const tools = [
          "check_permissions",
          "list_windows",
          "get_window_state",
          "click",
          "type_text",
        ];
        const data: Record<string, Input> = {
          check_permissions: state.permission ?? {
            accessibility: true,
            screen_recording: true,
            secure_event_input_enabled: state.secure,
          },
          list_windows: { windows: state.windows },
          get_window_state: {
            ...win,
            degraded: state.degraded,
            elements: state.elements,
          },
          click: state.stale
            ? { effect: "refused", refusal: "private" }
            : state.input,
          type_text: state.input,
        };
        if (name === "get_window_state" && state.changed)
          state.windows = [{ ...win, title: "Changed" }];
        const result =
          message.method === "initialize"
            ? {
                protocolVersion: "2025-06-18",
                serverInfo: { name: "cua-driver", version: state.version },
              }
            : message.method === "tools/list"
              ? {
                  tools: tools
                    .filter((name) => name !== state.missing)
                    .map((name) => ({
                      name,
                      inputSchema: {
                        type: "object",
                        properties:
                          name === "check_permissions"
                            ? {
                                prompt: {},
                                ...(state.permission
                                  ? {}
                                  : { probe_direct_capture: {} }),
                              }
                            : {},
                      },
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

test("settings check only probes declared permissions and never reads windows or prompts", async () => {
  const state = fixture();
  await expect(dispatch("check", { prompt: true })).rejects.toMatchObject({
    code: "invalid_params",
  });
  expect(state.calls).toEqual([]);
  expect(await dispatch("check", {})).toMatchObject({
    platform: "macos",
    version: "0.91.1",
    ready: true,
    accessibility: true,
    screenRecording: true,
    secureInput: false,
  });
  expect(state.permissionArgs).toEqual([
    { prompt: false, probe_direct_capture: false },
  ]);
  expect(state.calls).toEqual([
    "process.spawn",
    "initialize",
    "notifications/initialized",
    "tools/list",
    "check_permissions",
    "process.stop",
  ]);
  state.version = "/private/driver";
  state.permission = {
    accessibility: true,
    screen_recording: false,
    source: {
      responsible_bundle_id: "codes.inf.ade",
      executable: "/private/runtime",
      pid: 42,
    },
  };
  expect(JSON.parse(JSON.stringify(await dispatch("check", {})))).toEqual({
    platform: "macos",
    ready: false,
    accessibility: true,
    screenRecording: false,
    secureInput: false,
    host: "codes.inf.ade",
  });
  for (const name of ["type_text", "click", "get_window_state"]) {
    state.missing = name;
    await expect(dispatch("check", {})).rejects.toMatchObject({
      code: "driver_incompatible",
    });
    expect(state.calls.at(-1)).toBe("process.stop");
  }
});

test("Linux detects X11, native Wayland and missing AT-SPI without disclosing session details", async () => {
  const state = fixture();
  state.permission = {
    atspi: true,
    x11: true,
    wayland: true,
    wayland_enabled: false,
    dbus_session_bus_address: "private",
  };
  expect(await dispatch("check", {})).toEqual({
    platform: "linux",
    version: "0.91.1",
    display: "X11",
    atspi: true,
    ready: true,
  });
  expect(state.permissionArgs).toEqual([{ prompt: false }]);
  state.permission.x11 = false;
  expect(await dispatch("check", {})).toMatchObject({
    display: null,
    ready: false,
  });
  state.permission.wayland_enabled = true;
  expect(await dispatch("check", {})).toMatchObject({
    display: "Wayland",
    ready: true,
  });
  state.permission.atspi = false;
  await expect(invoke(read)).rejects.toMatchObject({
    code: "driver_permissions",
  });
  expect(state.calls).not.toContain("list_windows");
});

test("Windows requires an interactive desktop and refuses unknown password status", async () => {
  const state = fixture();
  state.permission = {
    uia: true,
    post_message: true,
    source: { session_id: 0, executable: "private" },
  };
  expect(await dispatch("check", {})).toEqual({
    platform: "windows",
    version: "0.91.1",
    interactive: false,
    uia: true,
    postMessage: true,
    ready: false,
  });
  expect(state.permissionArgs).toEqual([{ prompt: false }]);
  await expect(invoke(read)).rejects.toMatchObject({
    code: "driver_permissions",
  });
  state.permission.source = {};
  expect(await dispatch("check", {})).toMatchObject({
    interactive: false,
    ready: false,
  });
  state.permission.source = { session_id: 1 };
  state.windows = [{ ...win, app_name: "calculator-helper.exe" }];
  await expect(invoke(read)).rejects.toMatchObject({
    code: "window_unavailable",
  });
  state.windows = [{ ...win, app_name: "calculator.exe" }];
  state.elements = [
    { ...button, role: "Button" },
    { ...button, role: "Edit", label: "Unknown" },
    { ...button, role: "Edit", label: "Password", is_password: true },
    {
      ...button,
      role: "Edit",
      label: "Title",
      is_password: false,
      value: "private",
      element_token: "s00000001:1",
    },
  ];
  expect(await invoke(read)).toMatchObject({
    controls: [
      { role: "Button", label: "Add" },
      { role: "Edit", label: "Title" },
    ],
  });
  await invoke({ ...read, app: "Calculator.exe" });
  expect(
    await invoke({ ...click, app: "CALCULATOR.EXE", role: "Button" }),
  ).toEqual({
    effect: "confirmed",
  });
  state.degraded = true;
  await expect(invoke({ ...click, role: "Button" })).rejects.toMatchObject({
    code: "control_unavailable",
  });
  expect(state.calls.filter((name) => name === "click")).toHaveLength(1);
  state.degraded = false;
  expect(
    await invoke({
      ...click,
      action: "type",
      role: "Edit",
      label: "Title",
      text: "Hello",
    }),
  ).toEqual({ effect: "confirmed" });
  expect(state.calls.filter((c) => c === "turn.ask")).toHaveLength(1);
  await invoke({ action: "disconnect", app: "calculator.EXE" }, "another");
  const before = state.calls.length;
  await expect(invoke({ ...click, role: "Button" })).rejects.toMatchObject({
    code: "read_required",
  });
  expect(state.calls).toHaveLength(before);
});

test("case-sensitive desktop grants never match Windows aliases", async () => {
  const state = fixture();
  for (const permission of [
    { accessibility: true, screen_recording: true },
    { atspi: true, x11: true },
  ]) {
    state.permission = permission;
    await invoke(read);
    for (const app of ["calculator", "Calculator.exe"])
      await expect(invoke({ ...click, app })).rejects.toMatchObject({
        code: "read_required",
      });
    await invoke({ action: "disconnect", app: read.app });
  }
});

test("AT-SPI controls accept Cua readback evidence, never replay a sent but unverifiable click", async () => {
  const state = fixture();
  state.permission = { atspi: true, x11: true };
  state.elements = [
    { ...button, role: "push button" },
    { ...button, role: "text", label: "Title", element_token: "s00000001:0" },
    { ...button, role: "password text", label: "Secret" },
  ];
  expect(await invoke(read)).toMatchObject({
    controls: [
      { role: "push button", label: "Add" },
      { role: "text", label: "Title" },
    ],
  });
  state.input = {
    effect: "unverifiable",
    summary: "Sent, effect not verified",
  };
  await expect(invoke({ ...click, role: "push button" })).rejects.toMatchObject(
    { code: "input_unconfirmed" },
  );
  expect(state.calls.filter((c) => c === "click")).toHaveLength(1);
  const type = {
    ...click,
    action: "type",
    role: "text",
    label: "Title",
    text: "Hello",
  };
  state.input = {
    effect: "confirmed",
    evidence: [{ kind: "value_readback", detail: "Hello" }],
  };
  expect(await invoke(type)).toEqual({ effect: "confirmed" });
  state.input.verified = false;
  await expect(invoke(type)).rejects.toMatchObject({
    code: "input_unconfirmed",
  });
  state.input = { effect: "confirmed" };
  await expect(invoke(type)).rejects.toMatchObject({
    code: "input_unconfirmed",
  });
});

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
