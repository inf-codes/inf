import {
  type AppState,
  type Dispatch,
  isObject,
  type Json,
} from "@inf.codes/plugin-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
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

export function readStatus(state: AppState, node: string) {
  const view = state.nodes[node]?.snapshot?.plugins[plugin];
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
    online: state.nodes[node].online,
  };
}

export type Status = NonNullable<ReturnType<typeof readStatus>>;
export type Session = NonNullable<Status["session"]>;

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
    value.id !== session.id ||
    (session.ticket && value.ticket !== session.ticket)
  )
    return;
  const tool = session.tools.find((name) => name === value.tool);
  if (
    session.ticket &&
    (!tool ||
      typeof value.detail !== "string" ||
      typeof value.proof !== "string" ||
      !value.proof)
  )
    return;
  return {
    target: value.target,
    proof: typeof value.proof === "string" ? value.proof : undefined,
    tool,
    detail: typeof value.detail === "string" ? value.detail : "",
  };
}
