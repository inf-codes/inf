import type { Dispatch } from "@inf.codes/plugin-sdk";
import type { AgentInfo, ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { useEffect, useMemo } from "react";
import type { GroupSession } from "../chats/model";
import { catalog, warmModels } from "./catalog";
import { ProviderIcon } from "./icons";
import type { Provider } from "./model";

const forkableAcp = new Set([
  "acp-opencode",
  "acp-omp",
  "acp-hermes-agent",
  "acp-antigravity",
]);

export function agentInfo(provider: Provider): AgentInfo {
  const { id, name, available, enabled, kind, bridge } = provider;
  return {
    id,
    name,
    responseFormat: kind === "codex" ? "codex" : "standard",
    available,
    enabled,
    icon: <ProviderIcon provider={provider} />,
    plan: bridge && kind === "codex",
    sessionOptions: bridge,
    acceptEdits: bridge,
    permissionModes: provider.permissionModes,
    fork: bridge && (kind !== "acp" || forkableAcp.has(id)),
    steer: bridge && kind !== "acp",
  };
}

const agents = new WeakMap<Provider[], AgentInfo[]>();

export function agentList(providers: Provider[]) {
  const cached = agents.get(providers);
  if (cached) return cached;
  const entries = providers.map(agentInfo);
  agents.set(providers, entries);
  return entries;
}

// A stable loader keeps the picker effect independent of streaming snapshots.
export function useModelLoader(
  dispatch: Dispatch,
  chatId?: string,
  projectId?: string,
  session?: GroupSession,
): ModelSelector["load"] {
  return useMemo(
    () => catalog(dispatch).loader({ chatId, projectId, session }),
    [dispatch, chatId, projectId, session],
  );
}

export function useWarmModels(
  load: ModelSelector["load"],
  nodeId: string,
  providers: AgentInfo[],
  selected: string | undefined,
  online: boolean,
) {
  // A new snapshot is published for each streaming update. Only a change
  // to the actual catalog, destination or selected agent should start work.
  const ids = providers
    .filter((provider) => provider.available && provider.enabled)
    .map((provider) => provider.id);
  const request = JSON.stringify(
    selected && ids.includes(selected)
      ? [selected, ...ids.filter((id) => id !== selected)]
      : ids,
  );
  useEffect(() => {
    if (!nodeId || !online || request === "[]") return;
    let pending: AbortController | undefined;
    function warm() {
      pending?.abort();
      if (document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      // Let the first render finish and coalesce StrictMode remounts.
      queueMicrotask(() => {
        void warmModels(load, nodeId, JSON.parse(request), controller.signal);
      });
    }
    warm();
    document.addEventListener("visibilitychange", warm);
    return () => {
      pending?.abort();
      document.removeEventListener("visibilitychange", warm);
    };
  }, [nodeId, online, request, load]);
}

export let settingsMachine: string | undefined;
export function selectMachine(nodeId: string) {
  settingsMachine = nodeId;
}
