import { type PluginContext, useSettings } from "@inf.codes/plugin-sdk";
import type {
  Choice,
  ModelSelector,
  PermissionMode,
} from "@inf.codes/plugin-sdk/chat";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useChatComposer } from "../chats/model";
import { readReport } from "./diagnostics";
import { mode, readChoice, readProviders, readTurn, sendAction } from "./model";
import { setDefault, useDefault } from "./preferences";
import {
  agentList,
  selectMachine,
  useModelLoader,
  useWarmModels,
} from "./presentation";

interface Override {
  turnId?: string;
  choice: Choice | null;
}

export function selection(
  id: string | undefined,
  current: { id: string; choice: Choice } | undefined,
  override: Override | undefined,
  defaultChoice: Choice | null,
  initialAgent?: Choice | null,
) {
  if (!id) return defaultChoice;
  if (override && override.turnId === current?.id) return override.choice;
  return current?.choice ?? initialAgent ?? null;
}

// The local label is presentation-only. Resolve a saved ID on first display,
// sharing the same in-flight query as the model picker. Keep catalogs scoped.
function useNamedChoice(
  choice: Choice | null,
  preferred: Choice | null,
  load: ModelSelector["load"],
  node: string,
  available: boolean,
  group?: string,
) {
  const agent = choice?.provider;
  const model = choice?.model;
  const savedName =
    choice?.modelName ??
    (agent === preferred?.provider && model === preferred?.model
      ? preferred?.modelName
      : undefined);
  const [label, setLabel] = useState<{ key: string; name: string }>();
  const key = JSON.stringify([group, node, agent, model]);
  useEffect(() => {
    if (!available || !agent || !model || savedName || key === label?.key)
      return;
    let active = true;
    void load(node, agent, false).then(
      (models) => {
        const name = models.find((item) => item.id === model)?.name;
        if (name && active) setLabel({ key, name });
      },
      () => {
        /* A metadata failure must not block sending. */
      },
    );
    return () => {
      active = false;
    };
  }, [available, node, agent, model, load, savedName, key, label?.key]);
  const name = savedName ?? (key === label?.key ? label.name : undefined);
  return useMemo(
    () => (choice && name ? { ...choice, modelName: name } : choice),
    [choice, name],
  );
}

export function ProviderController({ state, dispatch }: PluginContext) {
  const { session, nodeId, id, online, locked, bind, projectId, initialAgent } =
    useChatComposer();
  const group = session?.group;
  const { openSettings } = useSettings();
  const load = useModelLoader(dispatch, id, projectId, session);
  const preferred = useDefault(nodeId, group);
  const scope = JSON.stringify([group, nodeId, id]);
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const turn = readTurn(state, nodeId, id);
  const providers = readProviders(state, nodeId);
  const agents = agentList(providers);
  const initial = useMemo(() => readChoice(initialAgent), [initialAgent]);
  const rawChoice = selection(id, turn, overrides[scope], preferred, initial);
  const provider = providers.find((item) => item.id === rawChoice?.provider);
  useWarmModels(load, nodeId, agents, rawChoice?.provider, online);
  const choice = useNamedChoice(
    rawChoice,
    preferred,
    load,
    nodeId,
    !!(online && provider?.available && provider.enabled),
    group,
  );
  const [grant, setGrant] = useState<{ key: string; mode: PermissionMode }>();
  const grantKey = JSON.stringify([
    group,
    nodeId,
    id,
    projectId,
    provider?.id,
    turn?.id,
  ]);
  const permissionMode =
    grant?.key === grantKey && provider?.permissionModes?.includes(grant.mode)
      ? grant.mode
      : undefined;
  useLayoutEffect(() => {
    setGrant((previous) =>
      previous?.key === grantKey && online ? previous : undefined,
    );
  }, [grantKey, online]);
  const status = mode(choice, provider, turn);
  const disabled = !online || locked || status === "busy";
  const providerId =
    provider?.bridge && status === "send" && online ? provider.id : undefined;
  const commands = useMemo(
    () =>
      providerId
        ? async () => {
            const result = await dispatch(nodeId, {
              plugin: "providers",
              action: "commands",
              payload: {
                id: providerId,
                ...(id ? { chatId: id } : projectId && { projectId }),
              },
            });
            const report = readReport("commands", result);
            return report.kind === "commands"
              ? report.commands
                  .filter(({ name }) => /^\/[\w.:-]{1,80}$/.test(name))
                  .map(({ name, description }) => ({
                    value: name.slice(1),
                    label: name.slice(1),
                    description,
                  }))
              : [];
          }
        : undefined,
    [dispatch, nodeId, providerId, id, projectId],
  );

  useLayoutEffect(() => {
    return bind({
      mode: status,
      selector: {
        choice,
        providers: agents,
        permissionMode:
          status === "busy" ? turn?.permissionMode : permissionMode,
        setPermissionMode(next) {
          if (disabled || !provider?.permissionModes?.includes(next)) return;
          setGrant({ key: grantKey, mode: next });
        },
        load,
        choose(next) {
          if (disabled) return;
          if (!id) {
            setDefault(nodeId, next, group);
            return;
          }
          setOverrides((previous) => ({
            ...previous,
            [scope]: { turnId: turn?.id, choice: next },
          }));
        },
        manage() {
          selectMachine(nodeId);
          openSettings("providers", "models");
        },
      },
      commands,
      action: choice
        ? (chat, text, skills) => {
            // A deliberate grant belongs to this submission only. Retries,
            // forked chats and a change of destination must not inherit it.
            setGrant(undefined);
            return sendAction(choice, chat, text, permissionMode, skills);
          }
        : undefined,
      created: (chat) => {
        // Pin the original provider even if the second RPC fails after create.
        const key = JSON.stringify([group, nodeId, chat]);
        setOverrides((previous) => ({ ...previous, [key]: { choice } }));
      },
    });
  }, [
    bind,
    group,
    choice,
    status,
    nodeId,
    commands,
    agents,
    load,
    disabled,
    id,
    scope,
    turn?.id,
    turn?.permissionMode,
    grantKey,
    permissionMode,
    provider,
    openSettings,
  ]);

  return null;
}
