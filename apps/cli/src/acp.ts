import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/rpc";
import { download } from "./marketplace-registry";

const url =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const builtins = new Set([
  "opencode",
  "omp",
  "grok",
  "hermes-agent",
  "antigravity",
  "fx",
]);
const maxAge = 6 * 60 * 60 * 1000;
const validId = /^[a-z][a-z0-9-]{0,59}$/;
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][\da-zA-Z.-]+)?$/;
const nodePackage = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const pythonPackage = /^[a-z0-9][a-z0-9._-]*$/i;

type Launch = {
  id: string;
  displayName: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};
type RecordFile = {
  agents: Launch[];
  registry?: Record<string, { version: string; defaults: Launch }>;
};

function validText(value: Json | undefined): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 512 &&
    !/\p{Cc}/u.test(value)
  );
}

function launch(
  id: string,
  displayName: string,
  version: string,
  distribution: Record<string, Json>,
): Launch | null {
  const node = isObject(distribution.npx);
  const item = node ? distribution.npx : distribution.uvx;
  if (
    !isObject(item) ||
    !validText(item.package) ||
    !versionPattern.test(version)
  )
    return null;
  const suffix = (node ? "@" : "==") + version;
  const name = item.package.slice(0, -suffix.length);
  if (
    !item.package.endsWith(suffix) ||
    !(node ? nodePackage : pythonPackage).test(name)
  )
    return null;
  const { args = [], env = {} } = item;
  if (
    !Array.isArray(args) ||
    args.length > 48 ||
    !args.every(validText) ||
    !isObject(env)
  )
    return null;
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (
      !/^[A-Z][A-Z0-9_]*$/.test(key) ||
      /^(?:PATH$|HOME$|LD_|DYLD_|BUN_|NODE_|BB_|INF_CODES_|PYTHON)/.test(key) ||
      !validText(value)
    )
      return null;
    vars[key] = value;
  }
  return {
    id,
    displayName,
    command: node ? "bun" : "uvx",
    args: [...(node ? ["x"] : []), item.package, ...args],
    env: vars,
  };
}

export function parseRegistry(registry: Json) {
  if (
    !isObject(registry) ||
    typeof registry.version !== "string" ||
    !registry.version.startsWith("1.") ||
    !Array.isArray(registry.agents)
  )
    throw Error("Unsupported ACP registry");
  const seen = new Set<string>();
  return registry.agents.flatMap((item) => {
    if (
      !isObject(item) ||
      typeof item.id !== "string" ||
      !validId.test(item.id) ||
      !validText(item.name) ||
      Buffer.byteLength(item.name) > 128 ||
      !validText(item.version) ||
      !isObject(item.distribution)
    )
      return [];
    const { id, name, version } = item;
    if (seen.has(id)) throw Error("Duplicate ACP agent");
    seen.add(id);
    return [
      {
        id,
        name,
        version,
        defaults: launch(id, name, version, item.distribution),
      },
    ];
  });
}

async function store(file: string, value: unknown) {
  const pending = `${file}.${crypto.randomUUID()}.tmp`;
  await writeFile(pending, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  await rename(pending, file);
}

async function catalog(
  home: string,
  refresh: boolean,
  fetcher: Parameters<typeof download>[2],
) {
  const path = join(home, "acp-registry.json");
  const cache = Bun.file(path);
  const saved = await cache
    .json()
    .then(parseRegistry)
    .catch(() => null);
  if (saved && !refresh && Date.now() - cache.lastModified < maxAge)
    return { items: saved, stale: false };
  try {
    const bytes = await download(url, 4 * 1024 * 1024, fetcher);
    const raw = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    const items = parseRegistry(raw);
    if (!items.length) throw Error("Empty ACP registry");
    await store(path, raw);
    return { items, stale: false };
  } catch (error) {
    if (!saved) throw error;
    return { items: saved, stale: true };
  }
}

export async function acpCommand(
  home: string,
  method: string,
  input: string | undefined,
  options: { refresh?: boolean; yes?: boolean },
  fetcher: Parameters<typeof download>[2] = fetch,
) {
  if (
    !["registry", "add", "remove"].includes(method) ||
    (method === "registry"
      ? input !== undefined
      : !input || !validId.test(input))
  )
    throw Error("Use acp registry or acp add|remove <agent-id>");
  await mkdir(home, { recursive: true, mode: 0o700 });
  const file = join(home, "acp-agents.json");
  const saved = Bun.file(file);
  const data: RecordFile = (await saved.exists())
    ? await saved.json()
    : { agents: [] };
  if (
    !Array.isArray(data?.agents) ||
    !data.agents.every(
      (a) => a && validId.test(a.id) && typeof a.command === "string",
    ) ||
    (data.registry !== undefined &&
      (!data.registry ||
        typeof data.registry !== "object" ||
        Array.isArray(data.registry)))
  )
    throw Error("Invalid acp-agents.json");
  const id = input ?? "";
  const existing = data.agents.find((a) => a.id === id);
  if (method === "remove") {
    if (!existing) throw Error("No such local ACP agent");
    data.agents = data.agents.filter((a) => a.id !== id);
    if (data.registry) delete data.registry[id];
    await store(file, data);
    return { removed: `acp-${id}` };
  }
  const { items, stale } = await catalog(home, !!options.refresh, fetcher);
  if (method === "registry")
    return {
      stale,
      agents: items.map(({ id, name, version, defaults }) => {
        const installed = data.agents.some((a) => a.id === id);
        const prior = data.registry?.[id]?.version;
        const status = builtins.has(id)
          ? "built in"
          : installed
            ? prior && prior !== version
              ? "update available"
              : "added"
            : defaults
              ? "available"
              : "manual install";
        return { id, name, version, status };
      }),
    };
  if (builtins.has(id))
    throw Error("Use provider enable for a built-in ACP agent");
  const item = items.find((a) => a.id === id);
  if (!item?.defaults)
    throw Error("Agent is unknown or requires manual installation");
  const { defaults, version } = item;
  if (!options.yes)
    throw Error(
      `Review ${JSON.stringify(defaults)} and use --yes to trust this agent on this machine`,
    );
  const previous = data.registry?.[id]?.defaults;
  if (existing && !previous) throw Error("A custom agent already uses this ID");
  if (existing && previous) {
    // Retain user overrides when advancing a registry package.
    if (existing.displayName === previous.displayName)
      existing.displayName = defaults.displayName;
    if (
      existing.command === previous.command &&
      Bun.deepEquals(existing.args, previous.args)
    ) {
      existing.command = defaults.command;
      existing.args = defaults.args;
    }
    if (Bun.deepEquals(existing.env, previous.env)) existing.env = defaults.env;
  } else data.agents.push(defaults);
  data.registry ??= {};
  data.registry[id] = { version, defaults };
  await store(file, data);
  return { provider: `acp-${id}`, version, stale };
}
