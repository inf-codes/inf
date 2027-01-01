import {
  type Input,
  type NativeStream,
  PluginError,
} from "@inf.codes/plugin-sdk/server";

const protocol = "2025-06-18";
type Method =
  | "check_permissions"
  | "list_windows"
  | "get_window_state"
  | "click"
  | "type_text";

export function object(value: unknown): value is Input {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export type DriverStatus = Awaited<ReturnType<typeof permissions>>;

function invalid(): never {
  throw new PluginError("driver_protocol", "Unexpected Cua Driver response.");
}

// One JSON-RPC session per tool invocation. Snapshot tokens never leave it.
export async function connect(
  stream: NativeStream,
  action: "read" | "click" | "type" | "check",
) {
  let sequence = 0;
  async function request(method: string, params: Input) {
    const id = ++sequence;
    await stream.write({ jsonrpc: "2.0", id, method, params });
    for (let count = 0; count < 16; count++) {
      const frame = await stream.read();
      if (frame.jsonrpc !== "2.0") invalid();
      if (
        frame.id === undefined &&
        typeof frame.method === "string" &&
        frame.method.startsWith("notifications/")
      )
        continue;
      if (
        frame.id !== id ||
        "error" in frame ||
        "method" in frame ||
        !object(frame.result)
      )
        invalid();
      return frame.result;
    }
    return invalid();
  }

  const hello = await request("initialize", {
    protocolVersion: protocol,
    capabilities: {},
    clientInfo: { name: "inf.computer-use", version: "1.0.3" },
  });
  if (
    hello.protocolVersion !== protocol ||
    !object(hello.serverInfo) ||
    hello.serverInfo.name !== "cua-driver"
  )
    invalid();
  await stream.write({ jsonrpc: "2.0", method: "notifications/initialized" });
  const { tools } = await request("tools/list", {});
  const required = ["check_permissions", "list_windows", "get_window_state"];
  if (action === "click" || action === "check") required.push("click");
  if (action === "type" || action === "check") required.push("type_text");
  if (
    !Array.isArray(tools) ||
    !required.every((name) =>
      tools.some((t) => t?.name === name && t.inputSchema?.type === "object"),
    )
  ) {
    throw new PluginError(
      "driver_incompatible",
      "Cua Driver must support the individual window tools.",
    );
  }

  const version = hello.serverInfo.version;
  const permissionArgs = tools.find((t) => t?.name === "check_permissions")
    ?.inputSchema?.properties;
  const call = async (name: Method, args: Input) => {
    const result = await request("tools/call", { name, arguments: args });
    const data = result.structuredContent;
    if (
      result.isError ||
      !object(data) ||
      data.refusal != null ||
      data.status === "refused" ||
      data.effect === "refused" ||
      data.error != null
    ) {
      throw new PluginError(
        "driver_refused",
        "Cua Driver could not perform the request.",
      );
    }
    return data;
  };
  return Object.assign(call, {
    captureProbe:
      object(permissionArgs) && "probe_direct_capture" in permissionArgs,
    version:
      typeof version === "string" && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)
        ? version
        : undefined,
  });
}

// Never expose raw source data, paths, process IDs, D-Bus addresses, or
// window data to Settings. The three backends return different facts.
export async function permissions(call: Awaited<ReturnType<typeof connect>>) {
  const data = await call("check_permissions", {
    prompt: false,
    ...(call.captureProbe && { probe_direct_capture: false }),
  });
  const source = object(data.source) ? data.source : undefined;
  const version = call.version;
  if (typeof data.atspi === "boolean" && typeof data.x11 === "boolean") {
    const display =
      data.wayland_enabled === true && data.wayland === true
        ? "Wayland"
        : data.x11
          ? "X11"
          : null;
    return {
      platform: "linux",
      version,
      display,
      atspi: data.atspi,
      ready: display !== null && data.atspi,
    } as const;
  }
  if (typeof data.uia === "boolean" && typeof data.post_message === "boolean") {
    const id = source?.session_id;
    const interactive =
      typeof id === "number" && Number.isSafeInteger(id) && id > 0;
    return {
      platform: "windows",
      version,
      interactive,
      uia: data.uia,
      postMessage: data.post_message,
      ready: interactive && data.uia && data.post_message,
    } as const;
  }
  if (
    typeof data.accessibility !== "boolean" ||
    typeof data.screen_recording !== "boolean" ||
    (data.secure_event_input_enabled != null &&
      typeof data.secure_event_input_enabled !== "boolean")
  )
    invalid();
  const bundle = source?.responsible_bundle_id;
  const secureInput = data.secure_event_input_enabled === true;
  return {
    platform: "macos",
    version,
    ready: data.accessibility && data.screen_recording && !secureInput,
    accessibility: data.accessibility,
    screenRecording: data.screen_recording,
    secureInput,
    host:
      typeof bundle === "string" && /^[a-zA-Z0-9.-]{1,128}$/.test(bundle)
        ? bundle
        : undefined,
  } as const;
}
