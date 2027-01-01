import {
  definePlugin,
  type Input,
  integer,
  type PluginContext,
  PluginError,
  type ToolRequest,
} from "@inf.codes/plugin-sdk/server";
import { access } from "./access.ts";
import { connect, object } from "./driver.ts";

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
  /^(inf|inf\.codes|arc|zen|bb)$|chrome|chromium|safari|firefox|brave|browser|edge|terminal|iterm|kitty|alacritty|wezterm|ghostty|keychain|password|keepass|bitwarden|securityagent|loginwindow|system settings|system preferences|pinentry/i;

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
  if (action === "type" && role === "AXTextField" && safe(text, 256))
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

async function windowsFor(call: Call, request: Request) {
  const { windows } = await call("list_windows", {
    on_screen_only: true,
    ...(request.action !== "read" && { pid: request.pid }),
  });
  const matches = [];
  if (!Array.isArray(windows))
    throw new PluginError("driver_protocol", "Missing window list.");
  for (const w of windows) {
    if (
      !object(w) ||
      w.app_name !== request.app ||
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

const roles = new Set([
  "AXButton",
  "AXCheckBox",
  "AXRadioButton",
  "AXTab",
  "AXMenuItem",
  "AXComboBox",
  "AXTextField",
  "AXLink",
  "AXSwitch",
]);

function control(row: unknown) {
  if (
    !object(row) ||
    row.is_password === true ||
    row.subrole === "AXSecureTextField" ||
    row.in_web_content === true ||
    row.enabled === false ||
    typeof row.role !== "string" ||
    !roles.has(row.role)
  )
    return;
  const label = [row.label, row.title, row.placeholder].find((v) =>
    safe(v, 128),
  );
  const token = row.element_token;
  if (
    !label ||
    (row.role === "AXTextField" && label === row.value) ||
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
  const permissions = await call("check_permissions", {
    prompt: false,
    probe_direct_capture: false,
  });
  if (
    permissions.accessibility !== true ||
    permissions.screen_recording !== true ||
    permissions.secure_event_input_enabled === true
  )
    throw new PluginError(
      "driver_permissions",
      "Check Mac Accessibility, Screen Recording and Secure Input.",
    );
  const windows = await windowsFor(call, request);
  const window = windows[0];
  if (request.action === "read") {
    await grant.approve(window.pid);
    if (windows.length > 1) return { windows: windows.slice(0, 32) };
    // The approval dialog may have been open while the window changed.
    const [current] = await windowsFor(call, {
      ...request,
      title: window.title,
    });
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
    state.degraded === true ||
    !Array.isArray(state.elements) ||
    state.elements.length > 120
  )
    throw new PluginError(
      "window_changed",
      "Cua Driver could not verify the requested window.",
    );
  const controls = state.elements.map(control).filter((c) => c !== undefined);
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
  await windowsFor(call, request);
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
    if (result.verified === true && result.effect === "confirmed")
      return { effect: "confirmed" };
  } catch {
    // The OS may already have received the event, even if the stream closed.
  }
  throw new PluginError(
    "input_unconfirmed",
    "Input was not confirmed. Inspect the window before taking another action. Do not retry automatically.",
  );
}

async function run(ctx: PluginContext, tool: ToolRequest) {
  const request = parse(tool.arguments);
  const grant = await access(ctx, tool, request.app);
  if (request.action === "disconnect") return grant.disconnect();
  if (request.action !== "read") grant.require(request.pid);
  const stream = await ctx.process
    .spawn({ binary: "cua-driver", operation: "mcp" })
    .catch((error) => {
      if (error instanceof PluginError && error.code === "binary_untrusted")
        throw new PluginError(
          error.code,
          "The Mac owner must authorize cua-driver in trusted-binaries.json. See the Computer Use README.",
        );
      throw error;
    });
  try {
    return await execute(await connect(stream, request.action), request, grant);
  } catch (error) {
    // The native deadline runs during a live chat question. An approved
    // read can resume in a fresh invocation without another prompt.
    if (
      request.action === "read" &&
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

export default definePlugin((ctx) => {
  ctx.tools.register((tool) => run(ctx, tool));
});
