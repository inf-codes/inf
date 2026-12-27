import type { PluginContext } from "@inf.codes/plugin-sdk";
import { useEffect, useState } from "react";
import { type ProjectFolder, readFolders } from "./model";

export function useFolders(
  { dispatch, state }: PluginContext,
  nodeId: string,
  enabled: boolean,
  chatId?: string,
) {
  const [folders, setFolders] = useState<ProjectFolder[] | null>();
  const [request, reload] = useState(0);
  // Unrelated changes (notably streaming replies) also advance the revision.
  const catalog = enabled
    ? JSON.stringify(state.nodes[nodeId]?.snapshot?.plugins.projects)
    : undefined;

  useEffect(() => {
    if (!enabled) {
      setFolders(undefined);
      return;
    }
    let live = true;
    void dispatch(nodeId, {
      plugin: "projects",
      action: "list",
      payload: chatId ? { chatId } : null,
    }).then(
      (result) => {
        if (live) setFolders(readFolders(result) ?? null);
      },
      () => {
        if (live) setFolders(null);
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, nodeId, dispatch, request, catalog, chatId]);
  return {
    folders: enabled ? folders : undefined,
    retry: () => reload((n) => n + 1),
  };
}
