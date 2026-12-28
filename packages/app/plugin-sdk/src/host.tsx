import {
  Component,
  type ComponentType,
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { Installation, SettingsPage } from "./catalog";
import type { ChatService } from "./chat";
import { navigateTo, settingsRoute, useRoute } from "./navigation";
import type {
  AppState,
  Dispatch,
  NetworkView,
  PluginContext,
  StateSource,
} from "./state";

export interface Plugin {
  /** Trusted data adapter for the chat UI. Sandboxed packages cannot set this. */
  chat?: ChatService;
  id: string;
  slot?: string;
  optional?: boolean;
  /** Request inert DOM boundaries for trusted, local inspection tools. */
  inspectSlots?: boolean;
  /** Trusted adapter for subscribing a contribution to part of a snapshot. */
  Binding?: ComponentType<BindingProps>;
  Component: ComponentType<PluginContext & { id: string; page?: string }>;
  contributions?: Readonly<Record<string, Plugin["Component"]>>;
  settings?: readonly (SettingsPage & {
    Component: Plugin["Component"];
    icon?: ReactNode;
    order?: number;
  })[];
}

export interface BindingProps {
  id: string;
  page?: string;
  slot?: string;
  Component: Plugin["Component"];
  dispatch: Dispatch;
  source: StateSource;
}

function FullState({ source, Component, dispatch, id, page }: BindingProps) {
  const state = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
    source.getSnapshot,
  );
  return <Component state={state} dispatch={dispatch} id={id} page={page} />;
}

export interface RegisteredPage extends SettingsPage {
  plugin: string;
  key: string;
  Component: Plugin["Component"];
  Binding?: Plugin["Binding"];
  icon?: ReactNode;
  order?: number;
}

interface Settings {
  pages: readonly RegisteredPage[];
  active: RegisteredPage | null;
  openSettings(plugin: string, page: string): void;
  closeSettings(): void;
}

interface Registry {
  chat?: ChatService;
  inspectSlots: boolean;
  dispatch: Dispatch;
  source: StateSource;
  catalog: AppState["catalog"];
  slots: ReadonlyMap<string, readonly Plugin[]>;
}

const RegistryContext = createContext<Registry | null>(null);
const SettingsContext = createContext<Settings | null>(null);
const Parents = createContext<readonly string[]>([]);
const Owner = createContext<string | null>(null);
const InsertDraft = createContext<((text: string) => void) | null>(null);

export function useChatService() {
  return useContext(RegistryContext)?.chat;
}

/** Only an enabled built-in can own a top-level page under its own ID. */
export function useBuiltinPages() {
  const registry = useContext(RegistryContext);
  if (!registry) return [];
  return Array.from(registry.slots.keys()).flatMap((slot) => {
    if (!slot.startsWith("page.")) return [];
    const id = slot.slice(5);
    const entry = registry.catalog.get(id);
    return entry?.status === "enabled" &&
      entry.digest === null &&
      registry.slots.get(slot)?.some((plugin) => plugin.id === id)
      ? [id]
      : [];
  });
}

function detached() {
  return () => {};
}

/** Read the latest owner when an action starts, even in a filtered binding. */
export function useNetworkSource() {
  return useContext(RegistryContext)?.source;
}

/** Nested controls may share a trusted binding's stable snapshot reader. */
export function useNetworkView(
  select?: (source: StateSource) => () => NetworkView,
): NetworkView | undefined {
  const source = useNetworkSource();
  const read = source
    ? (select?.(source) ?? source.getSnapshot)
    : () => undefined;
  return useSyncExternalStore(source?.subscribe ?? detached, read, read);
}

export function useSettings() {
  const settings = useContext(SettingsContext);
  if (!settings) throw new Error("Missing PluginHost");
  return settings;
}

export function SettingsContent({ fallback }: { fallback?: ReactNode }) {
  const registry = useContext(RegistryContext);
  const page = useContext(SettingsContext)?.active;
  if (!page || !registry) return null;
  const Binding = page.Binding ?? FullState;
  return (
    <Boundary key={page.key} fallback={fallback}>
      <Owner value={page.plugin}>
        <Binding
          Component={page.Component}
          id={page.plugin}
          page={page.id}
          dispatch={registry.dispatch}
          source={registry.source}
        />
      </Owner>
    </Boundary>
  );
}

export function settingsPages(plugins: readonly Plugin[]) {
  const pages = new Map<string, RegisteredPage>();
  for (const plugin of plugins) {
    for (const entry of plugin.settings ?? []) {
      const key = `${plugin.id}/${entry.id}`;
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(entry.id) || pages.has(key))
        throw new Error(`Invalid or duplicate settings page: ${key}`);
      pages.set(key, {
        ...entry,
        plugin: plugin.id,
        key,
        Binding: plugin.Binding,
      });
    }
  }
  return Array.from(pages.values()).sort(
    (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.key.localeCompare(b.key),
  );
}

/** Contributions can append to the local draft, never submit it. */
export function ComposerActions({
  onInsert,
}: {
  onInsert(text: string): void;
}) {
  return (
    <InsertDraft value={onInsert}>
      <Slot name="composer-actions" />
    </InsertDraft>
  );
}

export function useInsertDraft() {
  return useContext(InsertDraft);
}

function indexPlugins(plugins: readonly Plugin[]) {
  const slots = new Map<string, Plugin[]>();
  const ids = new Set<string>();
  for (const plugin of plugins) {
    if (!plugin.id || ids.has(plugin.id)) {
      throw new Error(`Invalid or duplicate plugin ID: ${plugin.id}`);
    }

    ids.add(plugin.id);
    const primary = plugin.slot ?? "root";
    if (plugin.contributions && Object.hasOwn(plugin.contributions, primary)) {
      throw new Error(`Duplicate slot: ${primary} in ${plugin.id}`);
    }
    for (const [name, Component] of Object.entries({
      [primary]: plugin.Component,
      ...plugin.contributions,
    })) {
      const list = slots.get(name) ?? [];
      list.push({ id: plugin.id, Component, Binding: plugin.Binding });
      slots.set(name, list);
    }
  }
  return slots;
}

class Boundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed
      ? (this.props.fallback ?? null)
      : this.props.children;
  }
}

export interface BuiltinAction {
  entry: Installation;
  /** The owning slot decides where and when to mount the plugin's content. */
  content: ReactNode;
}

type SlotProps = {
  name: string;
  fallback?: ReactNode;
  /** Select one shipped contribution by ID, never a sandboxed package. */
  builtin?: string;
  /** Present enabled built-ins as a group of host-rendered actions. */
  builtinActions?: ComponentType<{ actions: readonly BuiltinAction[] }>;
};

/** Publish a slot under the rendering plugin's ID, including on settings pages. */
export const PluginSlot = memo(function PluginSlot({
  name,
  ...props
}: SlotProps) {
  const owner = useContext(Owner);
  if (!owner || !/^[a-z][a-z0-9-]{0,63}$/.test(name))
    return props.fallback ?? null;
  return <Slot name={`${owner}.${name}`} {...props} />;
});

export const Slot = memo(function Slot({
  name,
  fallback,
  builtin,
  builtinActions: Actions,
}: SlotProps) {
  const registry = useContext(RegistryContext);
  const parents = useContext(Parents);
  const path = useMemo(() => [...parents, name], [parents, name]);
  if (!registry || parents.includes(name) || parents.length >= 12) return null;

  const entries = registry.slots.get(name) ?? [];
  const shipped = (id: string) => {
    const entry = registry.catalog.get(id);
    if (entry?.digest === null && entry.status === "enabled") return entry;
  };
  const plugins =
    builtin === undefined
      ? entries
      : entries.filter(({ id }) => id === builtin && shipped(id));
  const render = ({ id, Component, Binding = FullState }: Plugin) => (
    <Boundary key={id} fallback={plugins.length === 1 ? fallback : null}>
      <Owner value={id}>
        <Binding
          Component={Component}
          id={id}
          slot={name}
          dispatch={registry.dispatch}
          source={registry.source}
        />
      </Owner>
    </Boundary>
  );
  const actions =
    Actions &&
    plugins.flatMap((plugin) => {
      const entry = shipped(plugin.id);
      return entry ? [{ entry, content: render(plugin) }] : [];
    });
  const content = (actions ?? plugins).length ? (
    <Parents value={path}>
      {Actions && actions ? <Actions actions={actions} /> : plugins.map(render)}
    </Parents>
  ) : (
    fallback
  );

  // Keep the content at a stable React position when inspection is toggled.
  // Templates mark empty slots too, without wrapping flex/grid children.
  return (
    <>
      {registry.inspectSlots && (
        <template
          hidden
          data-inf-slot={name}
          data-contributors={(actions
            ? actions.map(({ entry }) => entry.manifest.id)
            : plugins.map(({ id }) => id)
          ).join(" ")}
          data-builtin={Actions ? "" : builtin}
        />
      )}
      {content}
      {registry.inspectSlots && <template hidden data-inf-end={name} />}
    </>
  );
});

export function PluginHost({
  plugins,
  dispatch,
  state,
}: {
  plugins: readonly Plugin[];
  dispatch: Dispatch;
  state: AppState | StateSource;
}) {
  const source = useMemo<StateSource>(
    () =>
      "getSnapshot" in state
        ? state
        : { subscribe: detached, getSnapshot: () => state },
    [state],
  );
  const read = () => source.getSnapshot().catalog;
  const catalog = useSyncExternalStore(source.subscribe, read, read);
  const slots = useMemo(() => indexPlugins(plugins), [plugins]);
  const chat = useMemo(() => {
    const adapters = plugins.filter((plugin) => plugin.chat);
    if (adapters.length > 1) throw Error("Multiple chat services registered");
    return adapters[0]?.chat;
  }, [plugins]);
  const pages = useMemo(() => settingsPages(plugins), [plugins]);
  const route = useRoute();
  const selected =
    route === "/settings"
      ? (pages[0]?.key ?? null)
      : route.startsWith("/settings/")
        ? route.slice("/settings/".length)
        : null;
  const active =
    selected === null
      ? null
      : (pages.find((page) => page.key === selected) ?? pages[0] ?? null);
  const openSettings = useCallback(
    (plugin: string, page: string) => navigateTo(settingsRoute(plugin, page)),
    [],
  );
  const closeSettings = useCallback(() => navigateTo("/"), []);
  useEffect(() => {
    // Remove stale links to pages that have been disabled.
    if (selected && active && selected !== active.key)
      navigateTo(settingsRoute(active.plugin, active.id), true);
  }, [selected, active]);
  const registry = useMemo(
    () => ({
      slots,
      catalog,
      chat,
      source,
      dispatch,
      inspectSlots: plugins.some((plugin) => plugin.inspectSlots),
    }),
    [plugins, slots, catalog, chat, source, dispatch],
  );
  const settings = useMemo(
    () => ({ pages, active, openSettings, closeSettings }),
    [pages, active, openSettings, closeSettings],
  );
  return (
    <RegistryContext value={registry}>
      <SettingsContext value={settings}>
        <Slot name="root" />
      </SettingsContext>
    </RegistryContext>
  );
}
