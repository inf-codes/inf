import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { createClient, Json } from "@inf.codes/plugin-sdk/rpc";

type Call = ReturnType<typeof createClient>["call"];

export async function providerCommand(
  call: Call,
  method: string,
  id: string | undefined,
  { target, all }: { target?: string; all?: boolean } = {},
): Promise<Json> {
  const request = (action: string, payload: Json = null) =>
    call("providers", action, payload, target);
  async function list() {
    const rows = await request("list");
    if (!Array.isArray(rows) || !rows.every(isObject))
      throw Error("Invalid provider list");
    return rows;
  }
  if (method === "list") {
    if (id) throw Error("Use provider list [--all]");
    return (await list())
      .filter((row) => all || row.enabled === true)
      .map((row) => ({ ...row, displayName: row.name }));
  }
  if (all) throw Error("--all is only valid for provider list");
  if (method === "models" && !id) {
    const available = (await list()).filter(
      (row) => row.enabled === true && row.available === true,
    );
    const first = available.find((row) => row.id === "codex") ?? available[0];
    if (typeof first?.id !== "string")
      throw Error("No available provider on this machine");
    id = first.id;
  }
  if (!id || !/^[a-z][a-z0-9-]{0,63}$/.test(id))
    throw Error("Expected a provider ID");
  if (["enable", "disable", "health", "usage", "commands"].includes(method))
    return request(method, { id });
  if (method !== "models")
    throw Error(
      "Use provider list, models, health, usage, commands, enable or disable",
    );
  const rows = await request("models", { id });
  if (!Array.isArray(rows) || !rows.every(isObject))
    throw Error("Invalid model list");
  return rows.map((row) => ({
    ...row,
    model: row.id,
    displayName: row.name,
    supportedReasoningEfforts: row.efforts ?? [],
    supportedServiceTiers: row.serviceTiers ?? [],
    isDefault: row.default === true,
  }));
}
