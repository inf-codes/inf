import { type PluginContext, useSettings } from "@inf.codes/plugin-sdk";
import type { Choice } from "@inf.codes/plugin-sdk/chat";
import { useLayoutEffect, useMemo, useState } from "react";
import { useChatComposer } from "../chats/model";
import { readReport } from "./diagnostics";
import { mode, readProviders, readTurn, sendAction } from "./model";
import { setDefault, useDefault } from "./preferences";
import { agentInfo, selectMachine, useModelLoader } from "./presentation";

interface Override {
  turnId?: string;
  choice: Choice | null;
}

export function selection(
  id: string | undefined,
  current: { id: string; choice: Choice } | undefined,
  override: Override | undefined,
  defaultChoice: Choice | null,
) {
  if (!id) return defaultChoice;
  if (override && override.turnId === current?.id) return override.choice;
  return current?.choice ?? null;
}

export function ProviderController({ state, dispatch }: PluginContext) {
  const { nodeId, id, online, locked, bind, projectId } = useChatComposer();
  const { openSettings } = useSettings();
  const load = useModelLoader(dispatch, id, projectId);
  const preferred = useDefault(nodeId);
  const scope = JSON.stringify([nodeId, id]);
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const turn = useMemo(() => readTurn(state, nodeId, id), [state, nodeId, id]);
  const providers = useMemo(
    () => readProviders(state, nodeId),
    [state, nodeId],
  );
  const agents = useMemo(() => providers.map(agentInfo), [providers]);
  const choice = selection(id, turn, overrides[scope], preferred);
  const provider = providers.find((item) => item.id === choice?.provider);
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
        load,
        choose(next) {
          if (disabled) return;
          if (!id) {
            setDefault(nodeId, next);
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
        ? (chat, text) => sendAction(choice, chat, text)
        : undefined,
      created: (chat) => {
        // Pin the original provider even if the second RPC fails after create.
        const key = JSON.stringify([nodeId, chat]);
        setOverrides((previous) => ({ ...previous, [key]: { choice } }));
      },
    });
  }, [
    bind,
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
    openSettings,
  ]);

  return null;
}
