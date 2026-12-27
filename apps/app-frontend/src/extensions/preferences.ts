import { isObject, type Json } from "@inf.codes/plugin-sdk";
import { useMemo, useSyncExternalStore } from "react";

type Settings = Record<string, Json>;
const listeners = new Set<() => void>();

export function preferences(id: string) {
  const key = `inf.codes.plugin.${id}.settings`;
  let serialized: string | null = null;
  let current: Settings = {};
  return {
    read() {
      try {
        const raw = localStorage.getItem(key);
        if (raw !== serialized) {
          const value = raw && JSON.parse(raw);
          current = isObject(value) ? value : {};
          serialized = raw;
        }
      } catch {
        // Reading settings is optional in a storage-restricted webview.
      }
      return current;
    },
    save(value: Settings) {
      localStorage.setItem(key, JSON.stringify(value));
      for (const notify of listeners) notify();
    },
  };
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function usePreferences(id: string) {
  const store = useMemo(() => preferences(id), [id]);
  const settings = useSyncExternalStore(subscribe, store.read, store.read);
  return { settings, save: store.save };
}
