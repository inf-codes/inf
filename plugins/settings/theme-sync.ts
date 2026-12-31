import {
  type SavedTheme,
  sameColors,
  validLibrary,
} from "@inf.codes/plugin-theme-assist/palette";
import {
  availableName,
  cachedLibrary,
  installedTheme,
  libraryKeyFor,
  newId,
  read,
  rememberComputer,
  select,
  useSetting,
  writeSetting,
} from "@inf.codes/plugin-theme-assist/themes";
import { useCore } from "@inf.codes/ui-runtime";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";

type Snapshot = { revision: number; themes: SavedTheme[] };
const backend = "inf.themes";
const subscribers = new Set<() => void>();
let warning = "";
function warn(text: string) {
  if (text === warning) return;
  warning = text;
  for (const listener of subscribers) listener();
}
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export function useLibraryStatus() {
  const { state, error } = useCore();
  const issue = useSyncExternalStore(subscribe, () => warning);
  const shared = state
    ? state.plugins.some(
        (item) => item.id === backend && item.enabled !== false,
      )
    : !!read(`${libraryKeyFor(undefined)}.synced`);
  return { shared, issue, online: !!state && shared && !error };
}

function same(a?: SavedTheme, b?: SavedTheme) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.name === b.name &&
      a.installedAs === b.installedAs &&
      sameColors(a.colors, b.colors))
  );
}
function equal(a: SavedTheme[], b: SavedTheme[]) {
  return (
    a.length === b.length &&
    a.every((t, i) => t.id === b[i].id && same(t, b[i]))
  );
}

// Only replay edits made since the last acknowledged library. An untouched
// offline copy must never bring back a theme removed on another device.
export function mergeLibrary(
  base: SavedTheme[],
  local: SavedTheme[],
  remote: SavedTheme[],
) {
  const original = new Map(base.map((t) => [t.id, t]));
  const edits = new Map(local.map((t) => [t.id, t]));
  const aliases = new Map<string, string>();
  const themes = remote.filter(
    (t) => edits.has(t.id) || !same(original.get(t.id), t),
  );
  for (const item of local) {
    const old = original.get(item.id);
    if (same(old, item)) continue;
    const index = themes.findIndex((t) => t.id === item.id);
    const current = themes[index];
    if (same(current, item)) continue;
    const replace = index >= 0 && same(old, current);
    // Preserve independent edits to the same palette as separate copies.
    if (!replace) {
      const match = installedTheme(themes, item);
      if (match) {
        aliases.set(item.id, match.id);
        continue;
      }
    }
    const id = replace || (!old && !current) ? item.id : newId();
    if (id !== item.id) aliases.set(item.id, id);
    const name = availableName(
      themes.filter((t) => t.id !== id),
      item.name,
    );
    const saved = { ...item, id, name };
    if (name !== item.name) saved.installedAs = item.installedAs ?? item.name;
    if (replace) themes[index] = saved;
    else themes.push(saved);
  }
  return { themes, aliases };
}

function checked(value: Snapshot) {
  if (
    !Number.isSafeInteger(value?.revision) ||
    value.revision < 0 ||
    !validLibrary(value.themes)
  )
    throw Error("Invalid theme library");
  return value;
}

// Settings stays mounted while theme cards can come and go in the chat.
// Both plugin bundles write the same device cache, even when offline.
export function useLibrarySync() {
  const { state, query, error, selected } = useCore();
  const node = state?.identity.nodeId;
  const key = libraryKeyFor(node);
  const raw = useSetting(key);
  const online =
    !!node &&
    !error &&
    state?.plugins.some((p) => p.id === backend && p.enabled !== false);
  const schedule = useRef<(delay: number) => void>(undefined);
  useLayoutEffect(() => {
    warn("");
    if (!node) return;
    try {
      rememberComputer(node);
    } catch {
      warn("Storage unavailable. Theme sync is paused.");
      return;
    }
    if (!online) return;
    const ack = `${key}.synced`;
    let live = true;
    let running = false;
    let again = false;
    let timer: number | undefined;
    let retry = 500;
    function request(delay: number) {
      if (!live) return;
      if (running) {
        again = true;
        return;
      }
      if (timer !== undefined && delay > 0) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, delay);
    }
    async function sync() {
      timer = undefined;
      running = true;
      again = false;
      let failed = false;
      try {
        const last = localStorage.getItem(ack);
        const remote = checked(
          await query<Snapshot>("plugin.call", {
            plugin: backend,
            method: "list",
            params: {},
          }),
        );
        if (!live) return;
        // Re-read after the network round trip to include intervening edits.
        if (last !== localStorage.getItem(ack)) {
          again = true;
          return;
        }
        const base = last === null ? [] : checked(JSON.parse(last)).themes;
        const local = cachedLibrary(key, base);
        const merged = mergeLibrary(base, local, remote.themes);
        if (merged.themes.length > 256) {
          warn(
            "The shared library holds 256 themes. Remove a theme to resume sync.",
          );
          return;
        }
        const saved = equal(remote.themes, merged.themes)
          ? remote
          : checked(
              await query<Snapshot>("plugin.call", {
                plugin: backend,
                method: "replace",
                params: {
                  expectedRevision: remote.revision,
                  themes: merged.themes,
                },
              }),
            );
        if (!live) return;
        if (last !== localStorage.getItem(ack)) {
          again = true;
          return;
        }
        const latest = cachedLibrary(key, local);
        const next = equal(latest, local)
          ? saved.themes
          : mergeLibrary(local, latest, saved.themes).themes;
        if (!equal(latest, next) || (next.length && read(key) === null))
          writeSetting(key, JSON.stringify(next));
        const active = read("inf.codes.theme");
        if (active && latest.some((t) => t.id === active)) {
          const target = merged.aliases.get(active) ?? active;
          if (!next.some((t) => t.id === target)) select("system");
          else if (target !== active) select(target);
        }
        if (last !== JSON.stringify(saved))
          localStorage.setItem(ack, JSON.stringify(saved));
        retry = 500;
        warn("");
      } catch {
        if (!live) return;
        // A lost write receipt or a revision conflict is reconciled by
        // reading the latest state before attempting another write.
        failed = true;
        if (retry > 500) warn("Themes are saved locally. Retrying sync…");
      } finally {
        running = false;
        if (failed) {
          request(retry);
          retry = Math.min(30000, retry * 2);
        } else if (again) request(0);
      }
    }
    schedule.current = request;
    request(0);
    const wake = () => request(0);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    return () => {
      live = false;
      schedule.current = undefined;
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
    };
  }, [node, key, online, query, selected]);

  // Core emits plugin.changed with each successful write. Coalesce unrelated
  // cursor changes during streaming, but publish local edits immediately.
  useEffect(() => schedule.current?.(1200), [state?.cursor]);
  useEffect(() => schedule.current?.(0), [raw]);
}
