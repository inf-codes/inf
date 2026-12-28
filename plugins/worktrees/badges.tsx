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
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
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

type Listener = (row: Badge | undefined, loaded: boolean) => void;

type Item = {
  listeners: Set<Listener>;
  current?: Badge;
  loaded: boolean;
  generation: number;
};

// One reader per live owner. Mounting ten rows for the same project asks
// for it once. Token updates, position changes and rerenders do not poll Git.
export class BranchReader {
  private projects = new Map<string, Item>();
  private scheduled = new Set<string>();

  constructor(
    readonly access: Channel,
    private readonly panel?: RefObject<HTMLElement | null>,
  ) {}

  watch(project: string, listener: Listener, refresh = false) {
    const item = this.projects.get(project) ?? {
      listeners: new Set<Listener>(),
      generation: 0,
      loaded: false,
    };
    if (!item.listeners.size || refresh) this.schedule(project);
    this.projects.set(project, item);
    item.listeners.add(listener);
    listener(item.current, item.loaded);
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
        // A focus or timer event may arrive in the same frame the panel is
        // hidden, before IntersectionObserver removes the subscriptions.
        if (this.panel) {
          const element = this.panel.current;
          if (!element?.isConnected || element.closest("[hidden]")) return;
        }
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
      if (item.loaded && JSON.stringify(next) === JSON.stringify(item.current))
        continue;
      item.current = next;
      item.loaded = true;
      for (const listener of item.listeners) listener(next, true);
    }
  }
}

const Readers = createContext<ReadonlyMap<string, BranchReader>>(new Map());
export const refreshMs = 15000;

type SearchIndex = {
  readers: ReadonlyMap<string, BranchReader>;
  scope: string;
  names: Map<string, string>;
  pending: boolean;
};

// Search owns the projects in the filtered list *before* text matching and
// folding. Neither a disappearing row nor a new character can drop a match.
export function useBranchSearch(
  panel: RefObject<HTMLElement | null>,
  candidates: ReadonlyArray<{ nodeId: string; item: { projectId?: string } }>,
) {
  const readers = useContext(Readers);
  const [visible, setVisible] = useState(false);
  const [index, setIndex] = useState<SearchIndex>();
  const scope = useMemo(() => {
    if (!readers.size || !candidates.length) return "";
    const keys = new Set<string>();
    for (const { nodeId, item } of candidates) {
      if (item.projectId && readers.has(nodeId))
        keys.add(JSON.stringify([nodeId, item.projectId]));
    }
    // Reordering chats and receiving equivalent snapshots during a turn
    // must not renew subscriptions or issue more status calls.
    return keys.size ? JSON.stringify([...keys].sort()) : "";
  }, [candidates, readers]);

  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) =>
      setVisible(!!entries.at(-1)?.isIntersecting),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [panel]);

  useLayoutEffect(() => {
    if (!visible || !scope) {
      setIndex(undefined);
      return;
    }
    const keys: string[] = JSON.parse(scope);
    const waiting = new Set(keys);
    const names = new Map<string, string>();
    let active = true;
    let queued = false;
    function publish() {
      queued = false;
      if (active)
        setIndex({
          readers,
          scope,
          names: new Map(names),
          pending: !!waiting.size,
        });
    }
    const stop = keys.map((key) => {
      const [nodeId, projectId] = JSON.parse(key);
      return readers.get(nodeId)?.watch(
        projectId,
        (row, loaded) => {
          if (!loaded) return;
          waiting.delete(key);
          if (row && !("missing" in row)) {
            const branch = "branch" in row ? row.branch : `HEAD · ${row.head}`;
            names.set(key, `${branch}\n${row.name}`);
          } else names.delete(key);
          if (!queued) queueMicrotask(publish);
          queued = true;
        },
        true,
      );
    });
    return () => {
      active = false;
      for (const end of stop) end?.();
    };
  }, [readers, scope, visible]);

  if (!scope || !visible) return;
  return index?.scope === scope && index.readers === readers
    ? index
    : { pending: true, names: undefined };
}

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
  panel,
  children,
}: {
  context: PluginContext;
  panel: RefObject<HTMLElement | null>;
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
        map.set(id, new BranchReader(channel(source, dispatch, target), panel));
    }
    return map;
  }, [source, identity, dispatch, panel]);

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

export function useBranch(nodeId: string, projectId?: string) {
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
      reader.watch(projectId, (value, loaded) => {
        if (loaded) setRecord({ reader, projectId, value });
      });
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
  const current =
    record && record.reader === reader && record.projectId === projectId;
  const row = current ? record.value : undefined;
  if (!row || !projectId)
    return { button, pending: !!reader && !!projectId && !current };
  const missing = "missing" in row;
  const ref = missing
    ? t("missing")
    : "branch" in row
      ? row.branch
      : `HEAD · ${row.head.slice(0, 10)}`;
  const name = !missing && row.name !== ref ? row.name : undefined;
  const full = missing
    ? ref
    : t("summary", {
        branch: "head" in row ? `HEAD · ${row.head}` : row.branch,
        folder: row.name,
        id: projectId.slice(0, 8),
      });
  return {
    button,
    known: !missing,
    full,
    line: (
      <span
        className="flex min-w-0 items-center gap-1 text-[0.8125rem] leading-4 font-normal text-muted-foreground md:pointer-fine:text-xs"
        title={full}
        data-worktree=""
      >
        {missing ? (
          <Folder className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <GitFork className="size-3 shrink-0" aria-hidden="true" />
        )}
        <ShortName value={ref} />
        {name && (
          <>
            <span aria-hidden="true">·</span>
            <ShortName value={name} />
          </>
        )}
      </span>
    ),
  };
}
