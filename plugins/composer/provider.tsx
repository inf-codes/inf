import { Bot, MessageSquareOff } from "@inf.codes/ui/components/icons";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { type Turn, useArea, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useState } from "react";
import { useModelLoader } from "./catalog";
import type { Options } from "./drafts";
import {
  type AgentInfo,
  type Choice,
  codex,
  freehand,
  notes,
  usesAcp,
} from "./models";

function glyph(id: string) {
  const Glyph = id === notes ? MessageSquareOff : Bot;
  return providerMark(id) ?? <Glyph aria-hidden className="size-4 shrink-0" />;
}

// Some adapters fill an absent display name with the wire identifier.
// Old drafts can also contain that placeholder in their modelName field.
function displayName(id?: string, name?: string) {
  const label = name?.trim();
  return id && label && label !== id ? label : undefined;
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
  const [saved, setSaved] = useState<{ key: string; model: string }>();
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
                sessionOptions: usesAcp(p.id),
                icon: glyph(p.id),
              },
            ]
          : [],
      ),
    [plugins],
  );
  const available = providers.some((p) => p.id === provider);
  const plugin = plugins?.find((p) => p.provider?.id === codex);
  const preferenceKey =
    state && plugin && available && provider === codex
      ? core.metadata.key(state.identity, plugin, "preferences")
      : undefined;
  useEffect(() => {
    if (!preferenceKey || error) return;
    let live = true;
    query<{ model: string }>("plugin.call", {
      plugin: codex,
      method: "preferences",
      params: {},
    }).then(
      (result) => {
        if (live) setSaved({ key: preferenceKey, model: result.model });
      },
      () => {
        if (live) setSaved(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [query, error, revision, preferenceKey]);
  const fallback =
    available && provider === codex
      ? (saved?.key === preferenceKey && saved?.model) ||
        (last?.providerId === provider ? last.model : "") ||
        ""
      : "";
  const { load, commands, models } = useModelLoader(core, provider, fallback);
  const selected = models?.find((m) =>
    value.model ? m.id === value.model : m.default,
  );
  // Prefer refreshed names. Only reuse a saved name for an explicit draft
  // selection. Defaults can change with the provider and have no saved name.
  const label =
    displayName(selected?.id, selected?.name) ??
    displayName(value.model, value.modelName) ??
    (provider === freehand ? value.model : undefined);
  const choice: Choice = {
    provider,
    model: value.model,
    modelName: available ? label : undefined,
    effort: value.effort,
    serviceTier:
      provider === codex && value.serviceTier === "priority"
        ? "fast"
        : value.serviceTier,
    promptMode: value.promptMode,
    sessionOptions: value.sessionOptions,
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
