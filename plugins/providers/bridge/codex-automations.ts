// The pinned host owns its app-server connection. Keep its discovery scoped
// and transient, just like the direct client in engine/src/codex/automations.rs.
type Request = (
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
) => Promise<unknown>;
type App = { enabled?: boolean };
type Settings = {
  config: {
    apps?: Record<string, App> | null;
    features?: { apps?: boolean };
    mcp_servers?: { codex_apps?: App };
  };
};
type Catalog = "legacy" | "installed" | "scoped";
type Scope = "scheduler" | "prefixed";
type Apps = Map<string, Scope>;
type Tool = {
  name?: string;
  _meta?: {
    connector_id?: string;
    connectorId?: string;
    connector_name?: string;
    connectorName?: string;
  };
};
type Page = {
  data: {
    name: string;
    tools: Record<string, Tool>;
    toolsError?: string | null;
  }[];
  nextCursor?: string | null;
};

function unavailable(): never {
  // Never include catalog, config, or transport details in provider errors.
  throw Error("codex_tools_unavailable");
}

function bounded(request: Request) {
  const end = performance.now() + 3000;
  return (method: string, params: Record<string, unknown>) => {
    const remaining = Math.ceil(end - performance.now());
    if (remaining <= 0) unavailable();
    return request(method, params, remaining);
  };
}

function appId(id: string | undefined) {
  if (
    typeof id !== "string" ||
    ["_default", "__proto__", "constructor", "prototype"].includes(id) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(id)
  )
    unavailable();
  return id;
}

async function installed(
  rpc: ReturnType<typeof bounded>,
  params: Record<string, unknown>,
  ids: Apps,
  catalog: Catalog,
) {
  const { apps } = (await rpc("app/installed", params)) as {
    apps: { id: string; runtimeName: string | null }[];
  };
  let incomplete = !apps.length;
  for (const app of apps) {
    const name = app.runtimeName?.trim();
    if (name?.toLowerCase() === "automations") {
      ids.set(appId(app.id), "scheduler");
    } else if (!name) {
      // Old clients expose raw methods under an opaque namespace. Leave
      // unqualified create/update on unidentified apps alone.
      if (catalog === "installed") {
        const id = appId(app.id);
        if (!ids.has(id)) ids.set(id, "prefixed");
      } else incomplete = true;
    }
  }
  return incomplete;
}

function scheduler(name: string, meta: Tool["_meta"]) {
  const app = meta?.connector_name?.trim() || meta?.connectorName?.trim();
  if (app && app.toLowerCase() !== "automations") return;
  const id = meta?.connector_id ?? meta?.connectorId;
  const prefix = /^(.*?)(?:create|update|peek)$/.exec(name)?.[1];
  if (prefix == null) return;
  const base = /^(.*)[_./]$/.exec(prefix)?.[1];
  if (
    base !== "automations" &&
    !(app && (!prefix || prefix === "_" || (base != null && base === id)))
  )
    return;
  return { id: appId(id), named: !!app };
}

async function discover(
  rpc: ReturnType<typeof bounded>,
  ids: Apps,
  threadId?: string,
) {
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = (await rpc("mcpServerStatus/list", {
      serverName: "codex_apps",
      detail: "toolsAndAuthOnly",
      limit: 100,
      threadId,
      cursor,
    })) as Page;
    for (const row of page.data) {
      if (row.name !== "codex_apps") continue;
      if (row.toolsError != null) unavailable();
      for (const [key, tool] of Object.entries(row.tools)) {
        const match = scheduler(tool.name ?? key, tool._meta);
        if (match && ids.get(match.id) !== "scheduler")
          ids.set(match.id, match.named ? "scheduler" : "prefixed");
      }
    }
    if (page.nextCursor == null) return;
    cursor = page.nextCursor;
    if (
      typeof cursor !== "string" ||
      !cursor ||
      cursor.length > 4096 ||
      cursors.size >= 7 ||
      cursors.has(cursor)
    )
      unavailable();
    cursors.add(cursor);
  }
}

// Codex normalizes multiple MCP spellings to the same model-facing name.
// The policy needs raw method keys, including dots inside a literal key.
function methods(id: string, scope: Scope) {
  const rules: Record<string, { enabled: false }> = {};
  const prefixes = ["automations_", "automations.", "automations/"];
  if (scope === "scheduler")
    prefixes.push("", "_", `${id}_`, `${id}.`, `${id}/`);
  for (const method of ["create", "update"]) {
    for (const prefix of prefixes) {
      rules[prefix + method] = { enabled: false };
    }
  }
  return rules;
}

export async function codexToolPolicy(
  request: Request,
  catalog: Catalog,
  cwd: string,
) {
  const config: Record<string, unknown> = {
    "features.in_app_local_automation": false,
  };
  if (catalog === "legacy") return { config };
  try {
    const rpc = bounded(request);
    const settings = (await rpc("config/read", {
      cwd,
      includeLayers: false,
      excludeOrigins: true,
    })) as Settings;
    const apps = settings.config.apps;
    const defaultOff = apps?._default?.enabled === false;
    if (
      settings.config.features?.apps === false ||
      settings.config.mcp_servers?.codex_apps?.enabled === false ||
      (defaultOff &&
        !Object.entries(apps).some(
          ([id, app]) => id !== "_default" && app.enabled !== false,
        ))
    )
      return { config };
    const ids: Apps = new Map();
    if (await installed(rpc, {}, ids, catalog)) {
      if (catalog === "scoped") await discover(rpc, ids);
      else await installed(rpc, { forceRefresh: true }, ids, catalog);
    }
    for (const [id, scope] of ids) {
      // An implicit app section must never override a disabled default.
      if (
        apps?.[id]?.enabled === false ||
        (!Object.hasOwn(apps ?? {}, id) && defaultOff)
      )
        continue;
      config[`apps.${id}.tools`] = methods(id, scope);
    }
    return {
      config,
      async verify(threadId: string) {
        // A late connector cannot be filtered retroactively in an open
        // connection. Reject before the first turn and never replay input.
        try {
          const current: Apps = new Map();
          const check = bounded(request);
          if (
            (await installed(check, { threadId }, current, catalog)) &&
            catalog === "scoped"
          ) {
            await discover(check, current, threadId);
          }
          for (const [id, scope] of current) {
            const prior = ids.get(id);
            if (prior !== "scheduler" && prior !== scope) unavailable();
          }
        } catch {
          unavailable();
        }
      },
    };
  } catch {
    unavailable();
  }
}
