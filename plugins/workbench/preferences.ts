import {
  legacyVoiceModel,
  preferenceKeys,
  validPreference,
  validPreferences,
} from "@inf.codes/plugin-preferences/contract";
import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useRef } from "react";

type Values = Record<string, string>;
type Snapshot = { revision: number; values: Values };
type Cache = { values: Values; pending: Values; initial: boolean };
const plugin = "inf.preferences";
const locale = "inf.codes.locale";
const model = "inf.codes.voice.model";
const defaults: Values = {
  [locale]: "system",
  "inf.codes.theme": "system",
  "inf.codes.codeScheme": "auto",
  "inf.codes.chat-list.confirm-delete": "true",
  "inf.chat-list.grouping": "active",
  "inf.chat-list.waiting-first": "false",
  "inf.workbench.rail.v1": '{"order":[],"hidden":[]}',
  "inf.workbench.sidebar-width": "auto",
  "inf.workbench.right-width": "auto",
  "inf.codes.voice": "off",
  [model]: '{"language":"auto"}',
  "inf.codes.automatic-updates": "true",
};

function localKey(node: string, key: string) {
  return key === model ? `${model}.${node}` : key;
}

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Still deliver changes to mounted views in a private WebView.
  }
}

function openCache(node: string, key: string): Cache {
  const saved = read(key);
  if (saved) {
    try {
      const cache = JSON.parse(saved);
      if (validPreferences(cache?.values) && validPreferences(cache.pending))
        return cache;
    } catch {
      // Recover a damaged cache from Core without treating it as an edit.
    }
  }
  // Existing browser preferences belong to the first computer only. Import
  // explicit choices once, and only for fields still absent on that computer.
  const values: Values = {};
  const initial = !saved && !read("inf.preferences.owner");
  if (initial) write("inf.preferences.owner", node);
  // The speech model was already keyed by computer before shared settings.
  if (!saved) {
    for (const name of initial ? preferenceKeys : [model]) {
      const value = read(localKey(node, name));
      if (validPreference(name, value)) values[name] = value;
    }
  }
  return { values, pending: {}, initial: Object.keys(values).length > 0 };
}

function apply(node: string, cache: Cache) {
  for (const name of preferenceKeys) {
    const key = localKey(node, name);
    const value = cache.pending[name] ?? cache.values[name] ?? defaults[name];
    const current = read(key);
    if (
      current === value ||
      (current === null && value === defaults[name] && !(name in cache.values))
    )
      continue;
    write(key, value);
    window.dispatchEvent(
      new CustomEvent("inf.preferences.applied", { detail: { key, value } }),
    );
  }
}

function checked(snapshot: Snapshot) {
  if (
    !Number.isSafeInteger(snapshot?.revision) ||
    snapshot.revision < 0 ||
    !validPreferences(snapshot.values)
  )
    throw Error("Invalid preference snapshot");
  return snapshot;
}

export function usePreferences() {
  const { state, selected, local, error, changedPlugins } = useCore();
  const node = state?.identity.nodeId;
  const installed = state?.plugins.find(
    (p) => p.id === plugin && p.enabled !== false,
  );
  const enabled = !!installed;
  const [major, minor] = installed?.version?.split(".").map(Number) ?? [];
  const supportsLocale = major > 1 || (major === 1 && minor >= 2);
  const supportsVoiceLanguages = major > 1 || (major === 1 && minor >= 3);
  const schedule = useRef<((delay: number) => void) | undefined>(undefined);
  useLayoutEffect(() => {
    if (!node || !enabled) return;
    const owner = node;
    const key = `inf.preferences.v1.${node}`;
    const cache = openCache(node, key);
    const persist = () => {
      const data = JSON.stringify(cache);
      if (read(key) !== data) write(key, data);
    };
    // Both halves of a read/patch must target the same computer, even when
    // the user switches while the transport has a request in flight.
    async function rpc(method: "read" | "patch", params: object) {
      const call = {
        plugin,
        method,
        params: {
          ...params,
          ...(supportsLocale && { includeLocale: true }),
          ...(supportsVoiceLanguages && { includeVoiceLanguages: true }),
        },
      };
      return checked(
        selected === null
          ? await local<Snapshot>("plugin.call", call)
          : await local<Snapshot>("network.call", {
              peer: selected,
              method: "plugin.call",
              params: call,
            }),
      );
    }
    let live = true;
    let running = false;
    let queued = false;
    let timer: number | undefined;
    let retry = 500;

    function request(delay: number) {
      if (!live) return;
      if (running) {
        queued = true;
        return;
      }
      if (timer !== undefined && delay > 0) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, delay);
    }

    async function sync() {
      timer = undefined;
      running = true;
      queued = false;
      let failed = false;
      try {
        const remote = await rpc("read", {});
        if (!live) return;
        const changes = { ...cache.pending };
        if (cache.initial) {
          for (const [name, value] of Object.entries(cache.values)) {
            if (!(name in remote.values)) changes[name] ??= value;
          }
        }
        // Keep local language edits pending until the selected host upgrades.
        if (!supportsLocale) delete changes[locale];
        if (!supportsVoiceLanguages && changes[model])
          changes[model] = legacyVoiceModel(changes[model]);
        const saved = Object.keys(changes).some(
          (name) => remote.values[name] !== changes[name],
        )
          ? await rpc("patch", { changes, expectedRevision: remote.revision })
          : remote;
        if (!live) return;
        // A new local edit may have arrived while patch was in flight.
        for (const [name, value] of Object.entries(cache.pending)) {
          if (saved.values[name] === value) delete cache.pending[name];
        }
        cache.values = saved.values;
        cache.initial = false;
        persist();
        apply(owner, cache);
        retry = 500;
      } catch {
        // A conflict or missing reply requires a fresh read before retrying.
        failed = true;
      } finally {
        running = false;
        if (queued) request(0);
        else if (failed) {
          request(retry);
          retry = Math.min(30000, retry * 2);
        }
      }
    }

    function edited(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (typeof detail?.key !== "string") return;
      const name = detail.key === localKey(owner, model) ? model : detail.key;
      if (
        detail.key !== localKey(owner, name) ||
        !validPreference(name, detail.value)
      )
        return;
      cache.pending[name] = detail.value;
      persist();
      // Coalesce pointer events while the sidebar is dragged.
      request(name.endsWith("-width") ? 140 : 0);
    }
    const wake = () => request(0);
    schedule.current = request;
    window.addEventListener("inf.preferences.edited", edited);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    persist();
    apply(node, cache);
    request(0);
    return () => {
      live = false;
      schedule.current = undefined;
      window.clearTimeout(timer);
      window.removeEventListener("inf.preferences.edited", edited);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [node, enabled, local, selected, supportsLocale, supportsVoiceLanguages]);
  // Successful plugin writes advance the Core cursor on every connected client.
  // Read a known preference edit on this poll. Unrelated chat activity can
  // still coalesce, and older event sources only need to provide a cursor.
  useEffect(
    () => schedule.current?.(changedPlugins?.includes(plugin) ? 0 : 650),
    [state?.cursor, changedPlugins],
  );
  useEffect(() => {
    if (!error) schedule.current?.(0);
  }, [error]);
}
