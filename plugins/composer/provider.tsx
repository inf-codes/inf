import { Bot, MessageSquareOff } from "@inf.codes/ui/components/icons";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { type Turn, useArea, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useState } from "react";
import { useModelLoader, useWarmModels } from "./catalog";
import type { Options } from "./drafts";
import { type AgentInfo, acp, type Choice, codex, notes } from "./models";

function glyph(id: string) {
  const Glyph = id === notes ? MessageSquareOff : Bot;
  return providerMark(id) ?? <Glyph aria-hidden className="size-4 shrink-0" />;
}
export function useProvider(
  provider: string,
  value: Options,
  last: Turn | undefined,
  revision?: number,
) {
  const core = useCore();
  const { state, query, error } = core;
  const pages = useArea("workbench.pages/v1");
  const settings = useArea("settings.pages/v1");
  const node = state?.identity.nodeId ?? "";
  const [saved, setSaved] = useState("");
  const plugins = state?.plugins;
  const providers: AgentInfo[] = useMemo(
    () =>
      (plugins ?? []).flatMap(({ provider: p, enabled, configured }) =>
        p && enabled !== false && configured !== false
          ? [
              {
                ...p,
                enabled: true,
                available: true,
                sessionOptions: p.id === acp,
                icon: glyph(p.id),
              },
            ]
          : [],
      ),
    [plugins],
  );
  const available = providers.some((p) => p.id === provider);
  useEffect(() => {
    if (!available || provider !== codex || error) return;
    let live = true;
    query<{ model: string }>("plugin.call", {
      plugin: codex,
      method: "preferences",
      params: {},
    }).then(
      (result) => {
        if (live) setSaved(result.model);
      },
      () => {
        if (live) setSaved("");
      },
    );
    return () => {
      live = false;
    };
  }, [query, provider, error, revision, available]);
  const fallback =
    available && provider === codex
      ? saved || (last?.providerId === provider ? last.model : "") || ""
      : "";
  const { load, commands } = useModelLoader(core, provider, fallback);
  useWarmModels(load, node, providers, provider, !error);
  const selected = load
    .peek?.(node, provider)
    ?.find((m) => (value.model ? m.id === value.model : m.default));
  const choice: Choice = {
    provider,
    model: value.model,
    modelName: available
      ? selected?.name || value.modelName || value.model || fallback
      : undefined,
    effort: value.effort,
    serviceTier: value.serviceTier,
    promptMode: value.promptMode,
    sessionOptions: value.sessionOptions,
    permission: value.permission,
  };
  function manage() {
    if (pages.canOpen("inf.settings/settings"))
      pages.open("inf.settings/settings");
    if (settings.canOpen("inf.providers/providers"))
      settings.open("inf.providers/providers");
  }
  return {
    node,
    providers,
    load,
    commands,
    choice,
    manage,
    selected,
    available,
  };
}
