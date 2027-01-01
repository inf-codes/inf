import { Button } from "@inf.codes/ui/components/button";
import { errorMessage, useCore, useI18n } from "@inf.codes/ui-runtime";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  appendPage,
  type Page,
  pluginId,
  type Row,
  type Status,
} from "./model";

import { useListings } from "./preload";
export const WorkChanged = createContext(() => {});
export const Visible = createContext(true);

// Mount a tab on first use, then keep its DOM (including scroll and loaded
// pages) until its parent or query changes. Inactive tabs do not start reads.
export function TabPanel({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const visible = useContext(Visible);
  const [visited, visit] = useState(active);
  useLayoutEffect(() => {
    if (active) visit(true);
  }, [active]);
  if (!active && !visited) return null;
  return (
    <Visible.Provider value={visible && active}>
      <div hidden={!active} className="gh-tab-panel">
        {children}
      </div>
    </Visible.Provider>
  );
}

export const Revision = createContext<Status["revision"] | undefined>(
  undefined,
);
type Params = Record<string, unknown>;

// Keep reads separate from commands. Changing computers remounts the whole
// page. A late reply cannot replace a different list or open a remote chat.
export function useRead<T>(method: string, params: Params) {
  const revision = useContext(Revision);
  const visible = useContext(Visible);
  const { query } = useCore();
  const listings = useListings();
  const key = JSON.stringify(
    method === "projects" ? params : { ...params, revision },
  );
  const listing = useMemo(
    () =>
      method === "status" || method === "projects" || method === "work"
        ? listings?.request(method, JSON.parse(key))
        : undefined,
    [listings, key, method],
  );
  const sequence = useRef(0);
  const [result, receive] = useState<{ key: string; value: T }>();
  const id = listing?.key ?? key;
  const data = result?.key === id ? result.value : listing?.peek<T>();
  const [error, fail] = useState("");
  const [loading, wait] = useState(true);
  const [failedPage, setFailedPage] = useState(false);
  const run = useCallback(
    async (after?: string, append?: (a: T, b: T) => T, force = true) => {
      const current = ++sequence.current;
      wait(true);
      fail("");
      try {
        const result = listing
          ? await listing.load<T>(force)
          : await query<T>("plugin.call", {
              plugin: pluginId,
              method,
              params: after ? { ...JSON.parse(key), after } : JSON.parse(key),
            });
        if (current === sequence.current)
          receive((previous) => ({
            key: id,
            value:
              append && previous?.key === id
                ? append(previous.value, result)
                : result,
          }));
      } catch (reason) {
        if (current === sequence.current) {
          setFailedPage(!!after);
          fail(errorMessage(reason));
        }
      } finally {
        if (current === sequence.current) wait(false);
      }
    },
    [method, key, query, listing, id],
  );
  const started = useRef(false);
  useEffect(() => {
    return () => {
      started.current = false;
      sequence.current++;
    };
  }, [run]);
  useEffect(() => {
    if (!visible || (started.current && !listing)) return;
    started.current = true;
    // On return, recheck the account and list cache without resetting
    // cursor-based contents such as Files or a discussion thread.
    void run(undefined, undefined, false);
  }, [visible, run, listing]);
  return { data, error, loading, failedPage, refresh: () => void run(), run };
}

export function usePage<T extends Page<Row>>(method: string, params: Params) {
  const { data, loading, error, failedPage, run, refresh } = useRead<T>(
    method,
    params,
  );
  const more = () => {
    if (!data?.next || loading) return;
    void run(data.next, appendPage);
  };
  return {
    data,
    refresh,
    loading,
    footer: (
      <Feedback
        loading={loading}
        error={error}
        retry={failedPage ? more : refresh}
        more={data?.next ? more : undefined}
      />
    ),
  };
}

export function Feedback({
  loading,
  error,
  retry,
  more,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  more?: () => void;
}) {
  const { t: tr } = useI18n("ui");
  if (loading)
    return (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        {tr("Loading…")}
      </p>
    );
  if (error)
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-2 py-2 text-sm text-destructive"
      >
        {error}
        <Button variant="outline" onClick={retry}>
          {tr("Try again")}
        </Button>
      </div>
    );
  return more ? (
    <Button className="w-full" variant="outline" onClick={more}>
      {tr("Load more")}
    </Button>
  ) : null;
}

type Write = "edit" | "create" | "comment" | "changeState" | "launch";

export function useAction() {
  const { plugin } = useCore();
  const listings = useListings();
  const changed = useContext(WorkChanged);
  const revision = useContext(Revision);
  const live = useRef(true);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState("");
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function submit<T>(
    method: Write,
    params: Params,
    done: (value: T) => void,
  ) {
    if (locked.current || !live.current) return;
    locked.current = true;
    setBusy(true);
    fail("");
    try {
      const result = await plugin<T>(pluginId, method, { ...params, revision });
      if (method !== "launch") {
        listings?.invalidateWork();
        if (live.current) changed();
      }
      if (live.current) done(result);
    } catch (reason) {
      if (live.current) fail(errorMessage(reason));
    } finally {
      locked.current = false;
      if (live.current) setBusy(false);
    }
  }
  return {
    busy,
    submit,
    notice: failure ? (
      <p role="alert" className="text-sm text-destructive">
        {failure} Check the current result before trying again.
      </p>
    ) : null,
  };
}
