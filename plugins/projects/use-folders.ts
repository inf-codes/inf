import type { PluginContext } from "@inf.codes/plugin-sdk";
import { useEffect, useMemo, useState } from "react";
import {
  type Project,
  type ProjectFolder,
  readFolders,
  readProject,
} from "./model";

// Single-computer pickers need neither other computers' projects nor a
// dispatch closure per row. Keep collection's last-value-wins ID semantics.
export function useNodeProjects(state: PluginContext["state"], nodeId: string) {
  const source = state.nodes[nodeId]?.snapshot?.plugins.projects;
  return useMemo(() => {
    const items = new Map<string, Project>();
    if (Array.isArray(source)) {
      for (const raw of source) {
        const project = readProject(raw);
        if (project) items.set(project.id, project);
      }
    }
    return [...items.values()];
  }, [source]);
}

export function useFolders(
  { dispatch, state }: PluginContext,
  nodeId: string,
  enabled: boolean,
  chatId?: string,
) {
  const [folders, setFolders] = useState<ProjectFolder[] | null>();
  const [request, reload] = useState(0);
  // Unrelated changes (notably streaming replies) also advance the revision.
  const source = enabled
    ? state.nodes[nodeId]?.snapshot?.plugins.projects
    : undefined;
  const catalog = useMemo(() => JSON.stringify(source), [source]);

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
