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

function invalid(): never {
  throw new PluginError("driver_protocol", "Unexpected Cua Driver response.");
}

// One JSON-RPC session per tool invocation. Snapshot tokens never leave it.
export async function connect(
  stream: NativeStream,
  action: "read" | "click" | "type",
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
    clientInfo: { name: "inf.computer-use", version: "1.0.0" },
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
  if (action !== "read")
    required.push(action === "click" ? "click" : "type_text");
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

  return async (name: Method, args: Input) => {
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
}
