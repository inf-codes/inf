import type { Dispatch } from "@inf.codes/plugin-sdk";
import type { AgentInfo, ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { useMemo } from "react";
import { catalog } from "./catalog";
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
    available,
    enabled,
    icon: <ProviderIcon provider={provider} />,
    plan: bridge && kind === "codex",
    sessionOptions: bridge,
    acceptEdits: bridge,
    fork: bridge && (kind !== "acp" || forkableAcp.has(id)),
    steer: bridge && kind !== "acp",
  };
}

// A stable loader keeps the picker effect independent of streaming snapshots.
export function useModelLoader(
  dispatch: Dispatch,
  chatId?: string,
  projectId?: string,
): ModelSelector["load"] {
  return useMemo(() => {
    const client = catalog(dispatch);
    const scope = chatId ? { chatId } : projectId ? { projectId } : undefined;
    return (nodeId, provider, refresh) =>
      client.load(nodeId, provider, refresh, scope);
  }, [dispatch, chatId, projectId]);
}

export let settingsMachine: string | undefined;
export function selectMachine(nodeId: string) {
  settingsMachine = nodeId;
}
