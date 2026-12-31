import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { errorMessage, useCore } from "@inf.codes/ui-runtime";
import { useCallback, useState } from "react";
import { type Memory, type Page, pluginId } from "./contract";

type Requests = { review: Page; history: Page; get: Memory };

export function useRead<M extends keyof Requests>(
  method: M,
  params: Record<string, unknown>,
  enabled = true,
) {
  const { query, state } = useCore();
  const key = JSON.stringify(params);
  const read = useCallback(
    () =>
      query<Requests[M]>("plugin.call", {
        plugin: pluginId,
        method,
        params: JSON.parse(key),
      }),
    [query, method, key],
  );
  const [snapshot, setSnapshot] = useState<{
    key: string;
    data?: Requests[M];
    error?: string;
  }>();
  const refresh = useSettingsRefresh({
    enabled,
    cursor: state?.cursor,
    read,
    onData(data) {
      setSnapshot({ key, data });
    },
    onError(reason) {
      // Keep an open editor mounted if a background read fails. Never reuse
      // a previous record for a different request.
      setSnapshot((previous) => ({
        key,
        data:
          method === "get" && previous?.key === key ? previous.data : undefined,
        error: errorMessage(reason),
      }));
    },
  });
  const result = snapshot?.key === key ? snapshot : undefined;
  return { data: result?.data, error: result?.error, refresh };
}

export type Choice = { value: string; label: string };
export const globalChoice = { value: "global", label: "Global" };
export const allChoice = { value: "all", label: "All memories" };

export function scopeChoices(projects: { id: string; name: string }[]) {
  const counts = new Map<string, number>();
  for (const { name } of projects)
    counts.set(name, (counts.get(name) ?? 0) + 1);
  return [
    globalChoice,
    ...projects.map(({ id, name }) => ({
      value: id,
      label:
        counts.get(name) !== 1 ||
        name === globalChoice.label ||
        name === allChoice.label
          ? `${name} (${id})`
          : name,
    })),
  ];
}

export function scopeLabel(projectId: string | null, choices: Choice[]) {
  if (projectId === null) return globalChoice.label;
  return (
    choices.find((item) => item.value === projectId)?.label ??
    `Project ${projectId}`
  );
}
