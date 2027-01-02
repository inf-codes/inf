import { type Network, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useState } from "react";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { backend } from "./model";

export type StepLabel = {
  mention: string;
  offset: number;
  providerId: string;
  model?: string;
  computer?: string;
};
type Relations = {
  parent?: { id: string; peer: string };
  tasks: {
    taskId: string;
    worker?: string;
    peer?: string;
    title: string;
    step: StepLabel;
  }[];
  routes: { turns: string[]; steps: StepLabel[] }[];
};

export function useRelations(chatId?: string, refresh = false) {
  const { state, query, error, local, selected } = useCore();
  const names = useDeviceNames();
  const available =
    !error &&
    state?.plugins.some(
      (p) =>
        p.id === backend &&
        p.enabled !== false &&
        p.methods?.includes("relations"),
    );
  const scope =
    available && chatId
      ? JSON.stringify([state?.identity, selected, chatId])
      : undefined;
  const [value, setValue] = useState<{
    scope: string;
    data: Relations;
    self?: string;
  }>();
  const last =
    scope && state?.turns.filter((turn) => turn.chatId === chatId).at(-1);
  // One lookup per change of turn, never for individual tokens in the stream.
  const key = last && [last.id, last.status].join("/");
  useEffect(() => {
    if (!scope || !chatId) return;
    let live = true;
    async function read(currentScope: string) {
      const data = await query<Relations>("plugin.call", {
        plugin: backend,
        method: "relations",
        params: { chatId },
      });
      if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.routes))
        return;
      const network =
        selected && (data.parent || data.tasks.some((t) => t.peer))
          ? await local<Network>("network.list", {})
          : undefined;
      if (live)
        setValue({
          scope: currentScope,
          data,
          self: network?.mobile ? undefined : network?.deviceId,
        });
    }
    void read(scope).catch(() => {
      if (live) setValue(undefined);
    });
    return () => {
      live = false;
    };
  }, [scope, chatId, selected, local, query, key, refresh]);
  const current = value && value.scope === scope ? value : undefined;
  return useMemo(() => {
    const data = current?.data;
    const address = (id: string) => ({
      name: names.get(id) ?? id,
      peer: id === current?.self ? null : id,
    });
    return {
      routes: data?.routes,
      tasks: data?.tasks,
      children:
        data?.tasks.flatMap((t) =>
          t.peer && t.worker
            ? [{ ...address(t.peer), id: t.worker, title: t.title }]
            : [],
        ) ?? [],
      parent: data?.parent
        ? { ...address(data.parent.peer), id: data.parent.id }
        : undefined,
    };
  }, [current, names]);
}
