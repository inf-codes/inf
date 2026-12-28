import {
  type Json,
  navigateTo,
  type StateSource,
  useNetworkSource,
  useRoute,
} from "@inf.codes/plugin-sdk";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { graphData } from "./graph-model";
import { type Owner, owner } from "./model";
import type { Channel } from "./session";

const route = "/inf-control";
type Link = { key: string; nodeId: string; taskId: string };
type Entry = { visit: number; link?: Link };
const entries = new WeakMap<StateSource, Entry>();

// Navigation is local to this webview. No group, chat or task identifiers
// belong in the URL or in persistent browser storage.
export function useGraphNavigation() {
  const source = useNetworkSource();
  const active = useRoute() === route;
  const entry = source && entries.get(source);
  return {
    active,
    entry,
    open(link?: Link) {
      if (!source || active) return;
      if (link) {
        const { nodeId } = link;
        const current = owner(
          source.getSnapshot(),
          nodeId,
          source.connection?.(nodeId)?.generation,
        );
        if (!current?.online || current.key !== link.key) return;
      }
      entries.set(source, { visit: (entry?.visit ?? 0) + 1, link });
      navigateTo(route);
    },
  };
}

function subscribe(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}
function shown() {
  return typeof document !== "undefined" && !document.hidden;
}

type Result<T> = { owner: string; key: string; value?: T; failed?: boolean };

// Dispatch has no transport abort handle. Cancel queued reads, detach pending
// replies on hide or switch, and keep the last matching page during refresh.
export function useGraphRead<T>(
  channel: Channel,
  target: Owner,
  identity: Json,
  query: (previous: T | undefined) => Json,
  parse: (value: Json) => T,
) {
  const visible = useSyncExternalStore(subscribe, shown, () => false);
  const enabled =
    useRoute() === route &&
    visible &&
    target.online &&
    target.supportsGraph &&
    target.revision > 0;
  const key = JSON.stringify([target.key, identity]);
  const [result, setResult] = useState<Result<T>>();
  const [retry, refresh] = useState(0);
  const matched = result?.key === key ? result : undefined;
  const read = useEffectEvent(async (signal: AbortSignal) => {
    if (signal.aborted || !enabled || !shown()) return;
    try {
      const response = await channel.invoke("graph", {
        installation: target.installation,
        epoch: target.epoch,
        query: query(matched?.value),
      });
      if (signal.aborted || !shown()) return;
      const value = parse(graphData(response, target));
      setResult({ owner: target.key, key, value });
    } catch {
      if (!signal.aborted && shown())
        setResult({ owner: target.key, key, failed: true });
    }
  });
  // A delivery can arrive faster than the round trip. A new revision marks
  // the current read dirty without cancelling it or postponing its timer.
  const invalidate = useRef<(revision: number) => void>(undefined);
  useLayoutEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let revision: number | undefined;
    let timer: number | undefined;
    let reading = false;
    function schedule(delay: number) {
      if (reading || timer !== undefined || controller.signal.aborted) return;
      timer = window.setTimeout(async () => {
        timer = undefined;
        const started = revision;
        reading = true;
        await read(controller.signal);
        reading = false;
        if (revision !== started) schedule(100);
      }, delay);
    }
    invalidate.current = (next) => {
      revision = next;
      schedule(100);
    };
    schedule(0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      invalidate.current = undefined;
    };
  }, [enabled, key, channel, retry]);
  useLayoutEffect(() => {
    invalidate.current?.(target.revision);
  }, [target.revision]);
  return {
    ...matched,
    previous: result?.owner === target.key ? result.value : undefined,
    retry() {
      setResult(undefined);
      refresh((n) => n + 1);
    },
  };
}
