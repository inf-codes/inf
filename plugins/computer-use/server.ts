import {
  definePlugin,
  type Input,
  integer,
  type PluginContext,
  PluginError,
  type ToolRequest,
} from "@inf.codes/plugin-sdk/server";
import { access, appName } from "./access.ts";
import { connect, object, permissions } from "./driver.ts";

function safe(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= limit &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  );
}

function invalid(): never {
  throw new PluginError(
    "invalid_params",
    "Use a named app for read and an exact window and control for input.",
  );
}

const restricted =
  /^(inf|inf\.codes|inf-desktop|arc|zen|bb|cmd|pwsh|powershell|conhost|consent|credentialuiBroker|logonui|xterm|konsole|gnome-control-center)(\.exe)?$|chrome|chromium|safari|firefox|brave|browser|edge|terminal|iterm|kitty|alacritty|wezterm|ghostty|keychain|password|keepass|bitwarden|securityagent|loginwindow|system ?settings|system preferences|pinentry|polkit|keyring|kwallet|askpass/i;

const fields = new Set(["AXTextField", "Edit", "entry", "text"]);

function parse(input: Input) {
  const { action, app, title, role, label, text } = input;
  if (
    !safe(app, 96) ||
    app !== app.trim() ||
    restricted.test(app) ||
    (title !== undefined && !safe(title, 256))
  )
    invalid();
  if (action === "disconnect" && Object.keys(input).length === 2)
    return { action, app } as const;
  if (action === "read") {
    if (Object.keys(input).some((k) => !["app", "title", "action"].includes(k)))
      invalid();
    return { action, app, title } as const;
  }
  if (
    (action !== "click" && action !== "type") ||
    !safe(title, 256) ||
    !safe(role, 48) ||
    !safe(label, 128)
  )
    invalid();
  const pid = integer(input, "pid");
  const windowId = integer(input, "windowId");
  if (!pid || !windowId) invalid();
  const target = { app, title, pid, windowId, role, label };
  if (action === "click" && text === undefined)
    return { action, ...target } as const;
  if (action === "type" && fields.has(role) && safe(text, 256))
    return { action, ...target, text } as const;
  return invalid();
}

type Request = Exclude<ReturnType<typeof parse>, { action: "disconnect" }>;
type Call = Awaited<ReturnType<typeof connect>>;

function positive(value: unknown) {
  const number =
    typeof value === "string" && /^[1-9]\d*$/.test(value)
      ? Number(value)
      : value;
  return typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
    ? number
    : undefined;
}

async function windowsFor(
  call: Call,
  request: Request,
  platform: keyof typeof roles,
) {
  const { windows } = await call("list_windows", {
    on_screen_only: true,
    ...(request.action !== "read" && { pid: request.pid }),
  });
  const matches = [];
  const expected = appName(request.app, platform);
  if (!Array.isArray(windows))
    throw new PluginError("driver_protocol", "Missing window list.");
  for (const w of windows) {
    if (
      !object(w) ||
      !expected ||
      !safe(w.app_name, 100) ||
      appName(w.app_name, platform) !== expected ||
      w.is_on_screen !== true ||
      w.minimized === true ||
      w.on_current_space === false ||
      (w.layer != null && w.layer !== 0) ||
      (w.kind != null && w.kind !== "normal") ||
      !safe(w.title, 256) ||
      (request.title !== undefined && w.title !== request.title)
    )
      continue;
    const pid = positive(w.pid);
    const windowId = positive(w.window_id);
    if (
      !pid ||
      !windowId ||
      (request.action !== "read" &&
        (pid !== request.pid || windowId !== request.windowId))
    )
      continue;
    matches.push({ app: request.app, title: w.title, pid, windowId });
  }
  if (
    !matches.length ||
    new Set(matches.map((w) => w.pid)).size !== 1 ||
    ((request.action !== "read" || request.title !== undefined) &&
      matches.length !== 1)
  )
    throw new PluginError(
      "window_unavailable",
      "Expected one visible matching window. Check the app and exact title.",
    );
  return matches;
}

const roles = {
  macos: new Set([
    "AXButton",
    "AXCheckBox",
    "AXRadioButton",
    "AXTab",
    "AXMenuItem",
    "AXComboBox",
    "AXTextField",
    "AXLink",
    "AXSwitch",
  ]),
  windows: new Set([
    "Button",
    "CheckBox",
    "RadioButton",
    "TabItem",
    "MenuItem",
    "ComboBox",
    "Edit",
    "Hyperlink",
  ]),
  linux: new Set([
    "button",
    "push button",
    "toggle button",
    "check box",
    "radio button",
    "page tab",
    "menu item",
    "combo box",
    "entry",
    "text",
    "link",
    "switch",
  ]),
};

function control(row: unknown, platform: keyof typeof roles) {
  if (
    !object(row) ||
    row.is_password === true ||
    (row.role === "Edit" && row.is_password !== false) ||
    row.subrole === "AXSecureTextField" ||
    row.in_web_content === true ||
    row.enabled === false ||
    typeof row.role !== "string" ||
    !roles[platform].has(row.role)
  )
    return;
  const label = [row.label, row.title, row.placeholder].find((v) =>
    safe(v, 128),
  );
  const token = row.element_token;
  if (
    !label ||
    (fields.has(row.role) && label === row.value) ||
    typeof token !== "string" ||
    !/^s[0-9a-f]{8}:\d{1,10}$/.test(token)
  )
    return;
  return { role: row.role, label, token };
}

async function execute(
  call: Call,
  request: Request,
  grant: Awaited<ReturnType<typeof access>>,
) {
  const status = await permissions(call);
  if (!status.ready)
    throw new PluginError(
      "driver_permissions",
      "Open Settings → Computer Use on the computer running the agent and check desktop access.",
    );
  const windows = await windowsFor(call, request, status.platform);
  const window = windows[0];
  if (request.action === "read") {
    await grant.approve(window.pid, status.platform);
    if (windows.length > 1) return { windows: windows.slice(0, 32) };
    // The approval dialog may have been open while the window changed.
    const [current] = await windowsFor(
      call,
      {
        ...request,
        title: window.title,
      },
      status.platform,
    );
    if (current.pid !== window.pid || current.windowId !== window.windowId)
      throw new PluginError("window_changed", "Read the app again.");
  }
  const target = { pid: window.pid, window_id: window.windowId };
  const state = await call("get_window_state", {
    ...target,
    tree_format: "elements",
    max_elements: 120,
    include_accessibility_tree: true,
    include_screenshot: false,
  });
  if (
    positive(state.pid) !== window.pid ||
    positive(state.window_id) !== window.windowId ||
    !Array.isArray(state.elements) ||
    state.elements.length > 120
  )
    throw new PluginError(
      "window_changed",
      "Cua Driver could not verify the requested window.",
    );
  if (state.degraded === true)
    throw new PluginError(
      "control_unavailable",
      "The app did not expose a reliable accessibility tree. Check the window and its accessibility settings.",
    );
  const controls = state.elements
    .map((row) => control(row, status.platform))
    .filter((c) => c !== undefined);
  if (request.action === "read")
    return {
      ...window,
      controls: controls.map(({ role, label }) => ({ role, label })),
    };
  const matches = controls.filter(
    (c) => c.role === request.role && c.label === request.label,
  );
  if (matches.length !== 1)
    throw new PluginError(
      "control_unavailable",
      "Expected one matching accessible control.",
    );
  // Recheck identity after the tree walk. Only the original token can receive input.
  await windowsFor(call, request, status.platform);
  const args = {
    target: { kind: "window", ...target },
    delivery_mode: "background",
    element_token: matches[0].token,
  };
  try {
    const result =
      request.action === "click"
        ? await call("click", args)
        : await call("type_text", {
            ...args,
            text: request.text,
            literal: true,
          });
    // Current Cua releases attach evidence to confirmed effects. Older
    // drivers expose a separate verified bit. Never infer success from prose.
    if (
      result.effect === "confirmed" &&
      (result.verified === true ||
        (result.verified === undefined &&
          Array.isArray(result.evidence) &&
          result.evidence.some(
            (item) =>
              object(item) &&
              typeof item.kind === "string" &&
              item.kind.length > 0,
          )))
    )
      return { effect: "confirmed" };
  } catch {
    // The OS may already have received the event, even if the stream closed.
  }
  throw new PluginError(
    "input_unconfirmed",
    "Input was not confirmed. Inspect the window before taking another action. Do not retry automatically.",
  );
}

async function withDriver<T>(
  ctx: PluginContext,
  action: Parameters<typeof connect>[1],
  use: (call: Call) => Promise<T>,
) {
  const stream = await ctx.process
    .spawn({ binary: "cua-driver", operation: "mcp" })
    .catch((error) => {
      if (error instanceof PluginError && error.code === "binary_untrusted")
        throw new PluginError(
          error.code,
          "Install or reconnect Cua Driver in Settings → Computer Use on the computer running the agent.",
        );
      throw error;
    });
  try {
    return await use(await connect(stream, action));
  } catch (error) {
    // The native deadline runs during a live chat question. An approved
    // read can resume in a fresh invocation without another prompt.
    if (
      action === "read" &&
      error instanceof PluginError &&
      error.code === "process_timeout"
    )
      throw new PluginError(
        error.code,
        "The read timed out. Repeat read once. An existing app approval remains valid.",
      );
    throw error;
  } finally {
    await stream.stop().catch(() => {});
  }
}

async function run(ctx: PluginContext, tool: ToolRequest) {
  const request = parse(tool.arguments);
  const grant = await access(ctx, tool, request.app);
  if (request.action === "disconnect") return grant.disconnect();
  if (request.action !== "read") await grant.require(request.pid);
  return withDriver(ctx, request.action, (call) =>
    execute(call, request, grant),
  );
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("check", (input) => {
    if (Object.keys(input).length) invalid();
    return withDriver(ctx, "check", permissions);
  });
  ctx.tools.register((tool) => run(ctx, tool));
});
