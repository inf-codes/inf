import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo } from "react";
import { type ProjectRepo, pluginId, type Status } from "./model";
import { initialFilter } from "./work-filter";

export function repoScope(projects: ProjectRepo[], selected?: ProjectRepo) {
  return [
    ...new Set(
      (selected ? [selected] : projects).map((p) => p.repo.toLowerCase()),
    ),
  ];
}

type Core = ReturnType<typeof useCore>;
type Listing = "status" | "projects" | "work";

// Keep only the connection metadata, repository directory and short list rows
// in the session cache. Never retain bodies, comments, credentials or writes.
function listings(
  metadata: Core["metadata"],
  query: Core["query"],
  node: string,
  roots: string,
) {
  const prefix = node + "/work/";
  function request(method: Listing, params: Record<string, unknown>) {
    const key =
      method === "status"
        ? node
        : method === "projects"
          ? node + "/projects/" + roots
          : prefix + JSON.stringify(params);
    return {
      key,
      peek: <T>() =>
        metadata.peek<T>(key, method === "status" ? 30000 : undefined),
      load: <T>(force = false) =>
        metadata.load<T>(
          key,
          () => query<T>("plugin.call", { plugin: pluginId, method, params }),
          force,
        ),
    };
  }
  return {
    request,
    invalidateWork: () => metadata.invalidatePrefix?.(prefix),
    async warm(projectId: string | undefined, active: () => boolean) {
      const session = request("status", {});
      const [status, { projects }] = await Promise.all([
        session.load<Status>(),
        request("projects", {}).load<{ projects: ProjectRepo[] }>(),
      ]);
      if (!active() || !status.configured || session.peek() !== status) return;
      const repos = repoScope(
        projects,
        projects.find((p) => p.id === projectId),
      );
      if (repos.length && repos.length <= 256)
        await request("work", {
          ...initialFilter,
          repos,
          revision: status.revision,
        }).load();
    },
  };
}

export function useListings() {
  const { metadata, query, state, error } = useCore();
  const plugin = state?.plugins.find(
    (p) => p.id === pluginId && p.enabled !== false,
  );
  const scope =
    state && !error && plugin
      ? metadata.key(state.identity, plugin, "github")
      : "";
  const roots = JSON.stringify(
    state?.projects.map((p) => [p.id, p.name, p.path]),
  );
  return useMemo(
    () => (scope ? listings(metadata, query, scope, roots) : undefined),
    [metadata, query, scope, roots],
  );
}

export function usePreload(projectId?: string) {
  const cache = useListings();
  const { state } = useCore();
  const hasProjects = !!state?.projects.length;
  useEffect(() => {
    if (!cache || !hasProjects) return;
    let active = true;
    let timer: number;
    function schedule() {
      window.clearTimeout(timer);
      if (!document.hidden)
        timer = window.setTimeout(
          () =>
            void cache
              ?.warm(projectId, () => active && !document.hidden)
              .catch(() => {}),
          350,
        );
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [cache, projectId, hasProjects]);
}
