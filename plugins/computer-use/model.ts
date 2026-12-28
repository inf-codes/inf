import {
  type AppState,
  type Dispatch,
  isObject,
  type Json,
  type NetworkView,
} from "@inf.codes/plugin-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { chatIdentity } from "../chat-renderer/disclosure";
import type { Provider } from "../providers/model";

export const plugin = "computer-use";

export const windowTools = [
  "read",
  "click",
  "type",
  "key",
  "scroll",
  "screenshot",
] as const;
export const tabTools = [
  "tabRead",
  "tabClick",
  "tabFill",
  "tabScroll",
] as const;
export type Tool = (typeof windowTools)[number] | (typeof tabTools)[number];
export type Route = "auto" | "driver" | "off";

const phases = [
  "missing",
  "installed",
  "downloading",
  "verifying",
  "checking",
  "permissions",
  "ready",
  "failed",
  "unsupported",
] as const;
const connections = [
  "pairing",
  "connecting",
  "connected",
  "paused",
  "executing",
] as const;
const problems = [
  "download",
  "checksum",
  "archive",
  "storage",
  "changed",
  "driver",
  "protocol",
  "permission",
  "secureInput",
  "window",
  "expired",
  "tab",
  "lost",
  "cancelled",
  "timeout",
] as const;
const checks = [
  "accessibility",
  "screen",
  "display",
  "atspi",
  "interactive",
  "uia",
] as const;
const tools = [...windowTools, ...tabTools];

function readTools(value: Json | undefined) {
  return tools.filter((name) => Array.isArray(value) && value.includes(name));
}

function readSession(value: Json | undefined) {
  if (!isObject(value)) return;
  const { id, chatId, provider, mode, route, ticket, expiresAt } = value;
  const status = connections.find((v) => v === value.status);
  if (
    !status ||
    typeof id !== "string" ||
    typeof chatId !== "string" ||
    typeof provider !== "string" ||
    typeof expiresAt !== "number" ||
    (mode !== "window" && mode !== "tab") ||
    (route !== "auto" && route !== "driver")
  )
    return;
  return {
    id,
    chatId,
    provider,
    mode,
    route,
    status,
    expiresAt,
    tools: readTools(value.tools),
    ticket: typeof ticket === "string" ? ticket : undefined,
  };
}

function readStatus(view: Json | undefined, node: string) {
  if (!isObject(view) || view.owner !== node) return;
  const { scope, platform, arch, version, progress, permissions, installed } =
    view;
  const phase = phases.find((p) => p === view.phase);
  if (
    !phase ||
    typeof scope !== "string" ||
    !scope ||
    typeof platform !== "string" ||
    typeof arch !== "string" ||
    typeof version !== "string" ||
    typeof installed !== "boolean"
  )
    return;
  return {
    node,
    scope,
    platform,
    arch,
    version,
    phase,
    installed,
    progress:
      typeof progress === "number" ? Math.min(100, Math.max(0, progress)) : 0,
    error: problems.find((p) => p === view.error),
    permissions: checks.flatMap((name) =>
      isObject(permissions) && typeof permissions[name] === "boolean"
        ? [{ name, granted: permissions[name] }]
        : [],
    ),
    tools: readTools(view.tools),
    session: readSession(view.session),
  };
}

// One dispatch function can follow a phone across groups. Use the same
// owner scope and unanimous legacy-peer fallback as the chat itself.
export function ownerKey(state: NetworkView, node: string, runtime?: string) {
  return JSON.stringify([chatIdentity(state, node, undefined).key, runtime]);
}

export function reviewKey(owner: string, session: Session) {
  return JSON.stringify([
    owner,
    session.chatId,
    session.provider,
    session.id,
    session.ticket,
  ]);
}

// A read-only refresh can answer an uncertain write before the next snapshot.
// A newer owner snapshot always wins over a late response to the query.
export function useStatus(state: AppState, node: string) {
  const owner = state.nodes[node];
  const snapshot = owner?.snapshot;
  const [checked, save] = useState<{
    identity: string;
    revision: number | undefined;
    result: NonNullable<ReturnType<typeof readStatus>>;
  }>();
  const advertised = readStatus(snapshot?.plugins[plugin], node);
  if (!advertised) return;
  const identity = ownerKey(state, node, advertised.scope);
  const current =
    checked?.identity === identity && checked.revision === snapshot?.revision
      ? checked.result
      : advertised;
  return {
    ...current,
    identity,
    online: owner.online,
    refresh(value: Json) {
      const result = readStatus(value, node);
      if (!result || result.scope !== current.scope) throw Error("unavailable");
      save({ identity, revision: snapshot?.revision, result });
    },
  };
}

export type Status = NonNullable<ReturnType<typeof useStatus>>;
export type Session = NonNullable<Status["session"]>;

export function namedOptions<T extends { id: string }>(
  rows: readonly T[],
  name: (row: T) => string,
) {
  const counts = new Map<string, number>();
  const options = rows.map((row) => {
    const label = name(row);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    return { value: row.id, label };
  });
  for (const option of options) {
    if (counts.get(option.label) !== 1)
      option.label = `${option.label} · ${option.value}`;
  }
  return options;
}

export function readWindows(input: Json) {
  if (!Array.isArray(input)) throw Error("unavailable");
  return input.flatMap((item) => {
    if (
      !isObject(item) ||
      typeof item.id !== "string" ||
      typeof item.label !== "string"
    )
      return [];
    return [{ value: item.id, label: item.label }];
  });
}

export function supported(provider: Provider) {
  return (
    provider.available &&
    provider.enabled &&
    (provider.bridge || provider.kind === "codex")
  );
}

// Keep every request on the chosen owner. A new runtime, including another
// group with a reused node name, has a different scope and must reject it.
export function call(
  dispatch: Dispatch,
  status: Status,
  action: string,
  payload: Record<string, Json> = {},
) {
  if (!status.online) throw Error("offline");
  return dispatch(status.node, {
    plugin,
    action,
    payload: { ...payload, owner: status.node, scope: status.scope },
  });
}

// Codex cannot add tool definitions when resuming an existing thread. A
// missing response is never permission to start a new one automatically.
export function useCatalog(
  dispatch: Dispatch,
  status: Status,
  chatId: string | undefined,
  provider: Provider | undefined,
  turn?: string,
) {
  const { node, scope, online } = status;
  const id = provider?.kind === "codex" ? provider.id : undefined;
  const [retry, setRetry] = useState(0);
  const key =
    chatId && id && online && !status.session
      ? JSON.stringify([node, scope, chatId, id, turn, retry])
      : "";
  const [saved, save] = useState<{
    key: string;
    tools: Tool[] | null;
    failed: boolean;
  }>();
  useEffect(() => {
    if (!key || !chatId || !id) return;
    let live = true;
    const failed = () => {
      if (live) save({ key, tools: [], failed: true });
    };
    void call(dispatch, status, "route", { chatId, provider: id }).then(
      (result) => {
        if (
          !isObject(result) ||
          (result.catalog !== null && !Array.isArray(result.catalog))
        )
          return failed();
        if (live)
          save({
            key,
            tools: result.catalog === null ? null : readTools(result.catalog),
            failed: false,
          });
      },
      failed,
    );
    return () => {
      live = false;
    };
  }, [dispatch, key, chatId, id]);
  const current = key && saved?.key === key ? saved : undefined;
  return {
    tools: current?.tools,
    failed: current?.failed,
    checking: !!key && !current,
    retry: () => setRetry((n) => n + 1),
  };
}

export function useAction(dispatch: Dispatch, status: Status) {
  const pending = useRef(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const run = useCallback(
    async (
      action: string,
      payload: Record<string, Json> = {},
      onResult?: (value: Json) => void,
    ) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(action);
      setError("");
      try {
        const result = await call(dispatch, status, action, payload);
        if (action === "status") status.refresh(result);
        onResult?.(result);
      } catch (reason) {
        const code = reason instanceof Error ? reason.message : reason;
        setError(
          code === "outcome_unknown"
            ? "unknown"
            : code === "busy"
              ? "busy"
              : code === "offline"
                ? "offline"
                : "failed",
        );
      } finally {
        pending.current = false;
        setBusy("");
      }
    },
    [dispatch, status],
  );
  return { run, busy, error };
}

export type Actions = ReturnType<typeof useAction>;

export function readReview(value: Json, session: Session) {
  if (
    !isObject(value) ||
    typeof value.target !== "string" ||
    !value.target.trim() ||
    value.id !== session.id ||
    (session.ticket && value.ticket !== session.ticket)
  )
    return;
  const tool = session.tools.find((name) => name === value.tool);
  const label = typeof value.label === "string" ? value.label : "";
  const parameter = typeof value.parameter === "string" ? value.parameter : "";
  const typing = tool === "type" || tool === "tabFill";
  const pointing = typing || tool === "click" || tool === "tabClick";
  const scrolling = tool === "scroll" || tool === "tabScroll";
  if (
    session.ticket &&
    (!tool ||
      typeof value.proof !== "string" ||
      !value.proof ||
      pointing !== !!label.trim() ||
      (typing && !parameter.trim()) ||
      (scrolling && !["up", "down"].includes(parameter)) ||
      (tool === "key" &&
        !["up", "down", "left", "right", "tab", "escape"].includes(
          parameter,
        )) ||
      (!typing && !scrolling && tool !== "key" && parameter !== ""))
  )
    return;
  return {
    target: value.target,
    proof: typeof value.proof === "string" ? value.proof : undefined,
    tool,
    label,
    parameter,
    typing,
  };
}
