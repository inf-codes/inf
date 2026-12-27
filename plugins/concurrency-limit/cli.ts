import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { createClient, Json } from "@inf.codes/plugin-sdk/rpc";
import {
  change,
  isHostId,
  maximum,
  parseLimit,
  pluginId,
  readSettings,
} from "./limits";

type Call = ReturnType<typeof createClient>["call"];

function line(row: Record<string, Json>) {
  const mode = row.override === null ? "auto" : row.override;
  const cpu = row.availableParallelism ?? "?";
  return `${row.id} · ${row.status} · ${cpu} CPUs · ${mode} (effective ${row.effectiveLimit}) · ${row.running} running · ${row.queued} queued`;
}

export async function concurrencyCommand(
  call: Call,
  args: string[],
  { target, json }: { target?: string; json?: boolean } = {},
) {
  const [method, first, second] = args;
  const hostId = method === "host" ? first : undefined;
  if (
    (method === "host" && (!isHostId(hostId) || args.length > 3)) ||
    (method === "global" && args.length > 2) ||
    (method === "status" && args.length > 1) ||
    !["host", "global", "status"].includes(method)
  )
    throw Error(
      "Use concurrency-limit status, global [limit] or host <id> [limit]",
    );
  const raw = hostId ? second : first;
  const reset = hostId ? "auto" : "unlimited";
  let payload: Json = null;
  if (raw !== undefined) {
    const limit = raw === reset ? null : parseLimit(raw);
    if (limit === undefined)
      throw Error(`Use ${reset} or a whole number from 0 to ${maximum}`);
    payload = change(hostId, limit);
  }
  const result = await call(
    pluginId,
    payload === null ? "configuration" : "update",
    payload,
    target,
  );
  const config = readSettings(result);
  if (
    !config ||
    !isObject(result) ||
    !Array.isArray(result.hosts) ||
    !result.hosts.every(isObject)
  )
    throw Error("Invalid concurrency configuration");
  if (hostId) {
    const row = result.hosts.find((host) => host.id === hostId);
    if (!row) throw Error(`Unknown computer ${hostId}`);
    return json ? JSON.stringify(row) : line(row);
  }
  const { globalLimit } = config;
  const overall = String(globalLimit ?? "unlimited");
  if (method === "global")
    return json ? JSON.stringify({ globalLimit }) : overall;
  return json
    ? JSON.stringify(result)
    : [`Overall limit · ${overall}`, ...result.hosts.map(line)].join("\n");
}
