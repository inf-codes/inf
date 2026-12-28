import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
import { Folder, GitFork } from "@inf.codes/ui/components/icons";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Badge,
  badge,
  type Channel,
  channel,
  owner,
  plugin,
} from "./model";

type Listener = (row: Badge | undefined) => void;

type Item = { listeners: Set<Listener>; current?: Badge; generation: number };

// One reader per live owner. Mounting ten rows for the same project asks
// for it once. Token updates, position changes and rerenders do not poll Git.
export class BranchReader {
  private projects = new Map<string, Item>();
  private scheduled = new Set<string>();

  constructor(readonly access: Channel) {}

  watch(project: string, listener: Listener) {
    const item = this.projects.get(project) ?? {
      listeners: new Set<Listener>(),
      generation: 0,
    };
    if (!this.projects.has(project)) {
      this.projects.set(project, item);
      this.schedule(project);
    }
    item.listeners.add(listener);
    listener(item.current);
    return () => {
      item.listeners.delete(listener);
      if (!item.listeners.size) this.projects.delete(project);
    };
  }

  refresh() {
    for (const id of this.projects.keys()) this.schedule(id);
  }

  private schedule(id: string) {
    if (!this.scheduled.size) {
      // Intersection observers of different rows may report visibility in
      // separate microtasks. Collect their reads into the next frame.
      const flush = () => {
        const ids = [...this.scheduled].filter((id) => this.projects.has(id));
        this.scheduled.clear();
        if (typeof document !== "undefined" && document.hidden) return;
        for (let i = 0; i < ids.length; i += 64)
          void this.read(ids.slice(i, i + 64));
      };
      if (typeof requestAnimationFrame === "function")
        requestAnimationFrame(flush);
      else queueMicrotask(flush);
    }
    this.scheduled.add(id);
  }

  private async read(projects: string[]) {
    const entries = projects.map((id) => {
      const item = this.projects.get(id);
      return { id, item, generation: item && ++item.generation };
    });
    const data = await this.access
      .request("status", { projects })
      .catch(() => undefined);
    const rows = isObject(data?.rows) ? data.rows : undefined;
    for (const { id, item, generation } of entries) {
      if (
        !item ||
        this.projects.get(id) !== item ||
        generation !== item.generation
      )
        continue;
      const next = this.access.live() ? badge(rows?.[id]) : undefined;
      if (JSON.stringify(next) === JSON.stringify(item.current)) continue;
      item.current = next;
      for (const listener of item.listeners) listener(next);
    }
  }
}

const Readers = createContext<ReadonlyMap<string, BranchReader>>(new Map());
export const refreshMs = 15000;

// Keep the end of long sibling names visible even when both share a prefix.
function ShortName({ value }: { value: string }) {
  const letters = Array.from(value);
  const split = letters.length > 14;
  return (
    <bdi dir="ltr" title={value} className="flex min-w-0">
      <span className="min-w-0 truncate">
        {split ? letters.slice(0, -7).join("") : value}
      </span>
      {split && (
        <span className="max-w-[65%] shrink-0 truncate">
          {letters.slice(-7).join("")}
        </span>
      )}
    </bdi>
  );
}

export function Branches({
  context,
  children,
}: {
  context: PluginContext;
  children: ReactNode;
}) {
  const { state, dispatch } = context;
  const source = useNetworkSource();
  const identity = JSON.stringify(
    Object.keys(state.nodes)
      .sort()
      .map((id) => owner(state, id, source?.connection?.(id)?.generation)?.key),
  );
  const readers = useMemo(() => {
    const map = new Map<string, BranchReader>();
    if (!source || !identity) return map;
    const value = source.getSnapshot();
    for (const id of Object.keys(value.nodes)) {
      const target = owner(value, id, source.connection?.(id)?.generation);
      if (target)
        map.set(id, new BranchReader(channel(source, dispatch, target)));
    }
    return map;
  }, [source, identity, dispatch]);

  useEffect(() => {
    if (!readers.size) return;
    const refresh = () => {
      if (!document.hidden)
        for (const reader of readers.values()) reader.refresh();
    };
    const timer = setInterval(refresh, refreshMs);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [readers]);

  return <Readers value={readers}>{children}</Readers>;
}

export function useBranch(
  nodeId: string,
  projectId?: string,
  project?: string,
) {
  const { t } = useTranslation(plugin);
  const reader = useContext(Readers).get(nodeId);
  const button = useRef<HTMLButtonElement>(null);
  const [record, setRecord] = useState<{
    reader: BranchReader;
    projectId: string;
    value?: Badge;
  }>();
  useEffect(() => {
    const element = button.current;
    if (!element || !reader || !projectId) return;
    let end: (() => void) | undefined;
    const watch = () =>
      reader.watch(projectId, (value) =>
        setRecord({ reader, projectId, value }),
      );
    if (typeof IntersectionObserver === "undefined") return watch();
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) end ??= watch();
      else {
        end?.();
        end = undefined;
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      end?.();
    };
  }, [reader, projectId]);
  const row =
    record && record.reader === reader && record.projectId === projectId
      ? record.value
      : undefined;
  if (!row || !projectId) return { button };
  const missing = "missing" in row;
  const ref = missing
    ? t("missing")
    : "branch" in row
      ? row.branch
      : `HEAD · ${row.head.slice(0, 10)}`;
  const name =
    !missing && row.name !== ref && row.name !== project ? row.name : undefined;
  const full = missing
    ? ref
    : t("summary", {
        branch: "head" in row ? `HEAD · ${row.head}` : row.branch,
        folder: row.name,
        id: projectId.slice(0, 8),
      });
  const primary = ref === project && name ? name : ref;
  return {
    button,
    known: !missing,
    full,
    line:
      primary === project ? null : (
        <span
          className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground"
          title={full}
          data-worktree=""
        >
          {missing ? (
            <Folder className="size-3 shrink-0" aria-hidden="true" />
          ) : (
            <GitFork className="size-3 shrink-0" aria-hidden="true" />
          )}
          <ShortName value={primary} />
          {name && name !== primary && (
            <>
              <span aria-hidden="true">·</span>
              <ShortName value={name} />
            </>
          )}
        </span>
      ),
  };
}
