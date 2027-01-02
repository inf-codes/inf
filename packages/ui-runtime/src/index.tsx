import { ChatLocale } from "@inf.codes/ui/components/chat-locale";
import { Toaster } from "@inf.codes/ui/components/toast";
import {
  Component,
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  type Attachment,
  type Chat,
  type Client,
  errorMessage,
  type Message,
  type Project,
  type Workspace,
} from "./client";
import {
  type Catalog,
  fallbackTags,
  I18nContext,
  textDirection,
  translator,
} from "./i18n";
import { LanguageStore } from "./language";
import {
  type Definitions,
  describePages,
  type NavigationAPI,
  navigationSlot,
  PageHistory,
  useNavigationArea,
} from "./navigation";

export type { AppUpdate, AppUpdateAction } from "./app-updates";
export * from "./binaries";
export * from "./client";
export {
  type Catalog,
  type Dictionary,
  type Translate,
  translator,
  useI18n,
  type Variables,
} from "./i18n";
export { pluginIcon } from "./isolated/surface";
export { type Area, PageOutlet, type PageProps } from "./navigation";
export * from "./updates";

import type { LocalViews } from "./updates";

/** Older UI hosts lack this export and require an unchanged set of slots on update. */
export const chatSelectionSlot = "chat.selection.actions/v1";

/** Snapshot for chat.selection.actions/v1. No Range, DOM node or full message. */
export type ChatSelectionActions = Readonly<{
  text: string;
  /** Multiline Markdown blockquote suitable for the draft, with skill mentions escaped. */
  quotation: string;
  chatId: string;
  turnId: string;
  messageId: string;
  role: Message["role"];
  canCompose: boolean;
  /** Append to this chat’s draft and focus it. Returns false if stale or rejected. */
  insertText(text: string): boolean;
  dismiss(): void;
}>;

/** Shared context for the workbench v1 slots. */
export interface Selection {
  project?: Project;
  workspace?: Workspace;
  chat?: Chat;
  openChat(id: string, peer?: string | null): void;
  openSidebar?(): void;
  newChat?(workspaceId?: string, peer?: string | null): void;
  createChat?(operationId: string): Promise<Chat>;
  draft?: { workspaceId?: string; id: string };
  openRepository(): void;
  closeRepository?(): void;
  /** Desktop targets for controls already owned by another trusted view.
   * Standalone indicators should contribute to workbench.status/v1. */
  statusBar?: {
    start(content: ReactNode): ReactNode;
    end(content: ReactNode): ReactNode;
  };
  /** Independent from the persistent connection area (workbench.bottom/v1). */
  bottomPanel?: {
    active?: string;
    show(id?: string): void;
  };
  /** Shared by the tool rail, trailing header actions and the right pane. */
  rightPanel?: {
    active?: string;
    compact: boolean;
    /** Render first in the split pane and in the sheet, in place of a local close button. */
    header?(closeLabel: string): ReactNode;
    /** A trusted widget can contribute a tab for the lifetime of its data.
     * Register in a layout effect, returning its disposer. The host owns the
     * tab bar, resize handle and compact overlay. */
    attach?(tab: {
      id: string;
      name: string;
      closeLabel: string;
      icon: { body: string; width?: number; height?: number };
    }): () => void;
    render?(id: string, content: ReactNode): ReactNode;
    /** In compact mode apply this style and render the divider inside the right sheet. */
    sheet?: { style: { width: number; maxWidth: string }; divider: ReactNode };
    show(id?: string): void;
  };
}

export interface AttachmentPreviewProps {
  file: Attachment;
  chatId: string;
  close(): void;
}

/** chat.composer/v1. Older chat views only provide the selection. */
export interface ComposerContext extends Selection {
  AttachmentPreview?: ComponentType<AttachmentPreviewProps>;
  /** After a successful send, reuse small image previews in attachment order. */
  rememberPreviews?(
    chatId: string,
    turnId: string,
    urls: (string | undefined)[],
  ): void;
}

/** Optional inline action target shared by trusted chat.widgets/v1 and
 * composer.context/v1 views. Full messages and forms stay in the widget stack. */
export interface ComposerActions extends Pick<Selection, "rightPanel"> {
  renderAction?(content: ReactNode): ReactNode;
}

interface ViewAPI extends NavigationAPI {
  /** Populated by the plugin compiler from locales/*.json, before setup runs. */
  i18n: { register(catalog: Catalog): void };
  slots: {
    add<P extends object>(name: string, view: ComponentType<P>): void;
  };
}
export type View = (api: ViewAPI) => void;

export const defineView = (setup: View) => setup;

const root = "app.root/v1";
type Contribution = {
  id: string;
  key: number;
  View: ComponentType<object>;
  navigation?: Definitions;
};
type Contributions = ReadonlyMap<string, Contribution>;
const empty: readonly Contribution[] = [];
export type SlotInfo = { name: string; owners: readonly string[] };

export class Registry {
  readonly language = new LanguageStore();
  readonly #translations = new WeakMap<Contributions, Catalog>();
  readonly #histories = new Map<string, PageHistory>();
  readonly #requiredRoot: string;
  readonly #slots = new Map<string, Contribution[]>();
  readonly #installed = new Map<string, Contributions>();
  readonly #disabled = new Set<string>();
  readonly #listeners = new Set<() => void>();
  readonly #mounted = new Map<string, number>();
  #inspectors = 0;
  #catalog?: readonly SlotInfo[];
  inspecting = () => this.#inspectors > 0;
  catalog = (): readonly SlotInfo[] => {
    if (!this.#catalog) {
      const names = new Set(this.#mounted.keys());
      for (const [name, views] of this.#slots) {
        if (views.length && name !== navigationSlot) names.add(name);
      }
      this.#catalog = [...names].sort().map((name) => ({
        name,
        owners: this.get(name).map((view) => view.id),
      }));
    }
    return this.#catalog;
  };
  #changed() {
    this.#catalog = undefined;
    for (const notify of this.#listeners) notify();
  }
  inspect() {
    if (++this.#inspectors === 1) this.#changed();
    return () => {
      if (--this.#inspectors === 0) this.#changed();
    };
  }
  mount(name: string) {
    const count = this.#mounted.get(name) ?? 0;
    this.#mounted.set(name, count + 1);
    if (!count && !this.get(name).length) this.#changed();
    return () => {
      const remaining = (this.#mounted.get(name) ?? 1) - 1;
      if (remaining) this.#mounted.set(name, remaining);
      else {
        this.#mounted.delete(name);
        if (!this.get(name).length) this.#changed();
      }
    };
  }
  readonly #failed = new WeakSet<Contributions>();
  #nextKey = 0;
  onRenderError?: (id: string) => void;

  constructor(
    requiredRoot: string,
    private readonly mandatory: readonly string[] = [],
  ) {
    this.#requiredRoot = requiredRoot;
  }

  #stage(id: string, setup: View): Contributions {
    const pending = new Map<string, Contribution>();
    const key = this.#nextKey++;
    const definitions: Definitions = { areas: [], items: [], pages: [] };
    const add: ViewAPI["slots"]["add"] = (name, view) => {
      if (name === root && id !== this.#requiredRoot) {
        throw Error(`The root slot belongs to ${this.#requiredRoot}`);
      }
      if (pending.has(name)) throw Error(`Duplicate slot: ${id}/${name}`);
      pending.set(name, { id, key, View: view as ComponentType<object> });
    };
    let catalog: Catalog | undefined;
    setup({
      i18n: {
        register(messages) {
          if (catalog) throw Error("Duplicate plugin dictionaries");
          catalog = messages;
        },
      },
      slots: {
        add(name, view) {
          if (name === navigationSlot || name.startsWith("ui.page/"))
            throw Error("Reserved navigation slot");
          add(name, view);
        },
      },
      ...describePages(id, definitions, add),
    });
    if (definitions.areas.length || definitions.pages.length) {
      for (const area of definitions.areas) {
        if (
          [...this.#installed].some(
            ([other, views]) =>
              other !== id &&
              views.get(navigationSlot)?.navigation?.areas.includes(area),
          )
        ) {
          throw Error(`Area already owned: ${area}`);
        }
      }
      pending.set(navigationSlot, {
        id,
        key,
        View: () => null,
        navigation: {
          areas: [...definitions.areas],
          pages: [...definitions.pages],
          items: [...definitions.items],
        },
      });
    }
    if (id === this.#requiredRoot && !pending.has(root)) {
      throw Error("Missing required root view");
    }
    // A retained setup callback cannot mutate the published slot set.
    const staged = new Map(pending);
    if (catalog) this.#translations.set(staged, catalog);
    return staged;
  }

  isRequired(id: string) {
    return id === this.#requiredRoot || this.mandatory.includes(id);
  }
  enabled(id: string) {
    return !this.#disabled.has(id);
  }
  setEnabled(id: string, enabled: boolean) {
    const views = this.#installed.get(id);
    if (!views) throw Error("Unknown UI plugin");
    if (!enabled && this.isRequired(id))
      throw Object.assign(Error("Required plugin"), {
        code: "builtin_required",
      });
    if (enabled === this.enabled(id)) return;
    if (enabled) this.#disabled.delete(id);
    else this.#disabled.add(id);
    this.#publish(id, views);
  }
  #publish(id: string, views: Contributions, remove = false) {
    const affected = new Set(views.keys());
    const previous = this.#installed.get(id);
    if (previous && previous !== views)
      for (const name of previous.keys()) affected.add(name);
    if (remove) {
      this.#installed.delete(id);
      this.#disabled.delete(id);
    } else this.#installed.set(id, views);
    for (const name of affected) {
      const current: Contribution[] = [];
      for (const [owner, contributions] of this.#installed) {
        const view = contributions.get(name);
        if (view && this.enabled(owner)) current.push(view);
      }
      this.#slots.set(name, current);
    }
    if (affected.has(navigationSlot)) {
      const definitions = this.get(navigationSlot).flatMap(
        (entry) => entry.navigation ?? [],
      );
      for (const history of this.#histories.values())
        history.reconcile(definitions);
    }
    // Publish all slot changes before notifying the first React subscriber.
    this.language.install(
      id,
      !remove && this.enabled(id) ? this.#translations.get(views) : undefined,
    );
    this.#changed();
  }

  register = (id: string, setup: View) => {
    if (this.#installed.has(id)) throw Error(`Duplicate UI plugin: ${id}`);
    const views = this.#stage(id, setup);
    this.#publish(id, views);
    return () => {
      if (this.#installed.get(id) === views && !this.isRequired(id))
        this.#publish(id, views, true);
    };
  };

  replace = (
    id: string,
    setup: View,
    mode: "release" | "development" = "release",
  ): (() => void) => {
    const previous = this.#installed.get(id);
    if (!previous) throw Error(`Unknown UI plugin: ${id}`);
    const next = this.#stage(id, setup);
    if (
      mode === "release" &&
      (next.size !== previous.size ||
        [...next.keys()].some((slot) => !previous.has(slot)))
    ) {
      throw Error(`Replacement must contribute the same slots: ${id}`);
    }
    this.#publish(id, next);
    return () => {
      // Roll back only this installation, preserving any later update.
      if (this.#installed.get(id) === next) this.#publish(id, previous);
    };
  };

  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => this.#listeners.delete(notify);
  };

  reportRenderError(name: string, { id, key }: Contribution) {
    const views = this.#installed.get(id);
    // Multiple slots can fail in one commit. Never roll back the restored
    // version because a sibling of the failing view reported a late error.
    if (!views || views.get(name)?.key !== key || this.#failed.has(views))
      return;
    this.#failed.add(views);
    try {
      this.onRenderError?.(id);
    } catch (reason) {
      console.error("Could not recover UI plugin", id, reason);
    }
  }

  get(name: string): readonly Contribution[] {
    return this.#slots.get(name) ?? empty;
  }

  historyFor(node: string) {
    let history = this.#histories.get(node);
    if (!history) {
      history = new PageHistory(node.startsWith("local:"));
      history.reconcile(
        this.get(navigationSlot).flatMap((entry) => entry.navigation ?? []),
      );
      this.#histories.set(node, history);
    }
    return history;
  }
}

interface Session {
  client: Client;
  registry: Registry;
  views?: LocalViews;
}

const Context = createContext<Session | null>(null);

function useSession() {
  const session = useContext(Context);
  if (!session) throw Error("No active UI session");
  return session;
}

export function useCore() {
  const { client } = useSession();
  const connection = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  return {
    ...connection,
    call: client.call,
    plugin: client.plugin,
    local: client.local,
    query: client.query,
    metadata: client.metadata,
    selectNode: client.selectNode,
  };
}

const ignoreChanges = () => () => {};
const emptyRevision = () => 0;
export function useViews() {
  const views = useSession().views;
  useSyncExternalStore(
    views?.subscribe ?? ignoreChanges,
    views?.snapshot ?? emptyRevision,
    views?.snapshot ?? emptyRevision,
  );
  return views;
}

export function useLanguage() {
  const { language } = useSession().registry;
  const state = useSyncExternalStore(
    language.subscribe,
    language.snapshot,
    language.snapshot,
  );
  return { ...state, setLanguage: language.setLanguage };
}

export function useArea(name: string) {
  const { client, registry } = useSession();
  const current = () => {
    const { state, selected } = client.getSnapshot();
    return state
      ? `${selected === null ? "local" : "remote"}:${state.identity.nodeId}`
      : "";
  };
  const node = useSyncExternalStore(client.subscribe, current, current);
  const area = useNavigationArea(name, registry.historyFor(node));
  const { locale } = useLanguage();
  const items = useMemo(
    () =>
      area.items.map((item) => {
        const label = registry.language.menuLabel(item.id, item.label, locale);
        return label === item.label ? item : { ...item, label };
      }),
    [area.items, locale, registry],
  );
  return { ...area, items };
}

class Boundary extends Component<
  { plugin: string; onError(): void; children: ReactNode },
  { message?: string }
> {
  state: { message?: string } = {};
  static getDerivedStateFromError(error: unknown) {
    return { message: errorMessage(error) };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    if (this.state.message !== undefined) {
      return (
        <p role="alert">
          {this.props.plugin} · {this.state.message}
        </p>
      );
    }
    return this.props.children;
  }
}

export function useSlotCatalog() {
  const { registry } = useSession();
  return useSyncExternalStore(
    registry.subscribe,
    registry.catalog,
    registry.catalog,
  );
}

export function useSlotInspection(active: boolean) {
  const { registry } = useSession();
  useEffect(
    () => (active ? registry.inspect() : undefined),
    [registry, active],
  );
}

const noMessages: Catalog = {};
function ViewLanguage({ id, children }: { id: string; children: ReactNode }) {
  const store = useSession().registry.language;
  const { locale } = useLanguage();
  const catalog = store.catalog(id) ?? noMessages;
  const value = useMemo(() => ({ locale, catalog }), [locale, catalog]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function Slot<P extends object>({
  name,
  context,
  owner,
}: {
  name: string;
  context: P;
  /** A tabbed panel mounts just the selected contribution. */
  owner?: string;
}) {
  const { registry } = useSession();
  const snapshot = () => registry.get(name);
  const views = useSyncExternalStore(registry.subscribe, snapshot, snapshot);
  useEffect(() => registry.mount(name), [registry, name]);
  const inspecting = useSyncExternalStore(
    registry.subscribe,
    registry.inspecting,
    registry.inspecting,
  );
  return (
    <>
      {inspecting && <template data-inf-slot-start={name} />}
      {views.map((view) =>
        owner !== undefined && owner !== view.id ? null : (
          <Boundary
            key={view.key}
            plugin={view.id}
            onError={() => registry.reportRenderError(name, view)}
          >
            <ViewLanguage id={view.id}>
              <view.View {...context} />
            </ViewLanguage>
          </Boundary>
        ),
      )}
      {inspecting && <template data-inf-slot-end={name} />}
    </>
  );
}

export function Runtime(session: Session) {
  const { language } = session.registry;
  const { locale } = useSyncExternalStore(
    language.subscribe,
    language.snapshot,
    language.snapshot,
  );
  useLayoutEffect(language.connect, [language]);
  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = textDirection(locale);
  }, [locale]);
  const tags = useMemo(() => fallbackTags(locale), [locale]);
  const [shell] = session.registry.get(root);
  if (!shell) throw Error("Missing required root view");
  const catalog = language.catalog(shell.id);
  const tr = translator(catalog ?? noMessages, locale, "ui");
  return (
    <Context.Provider value={session}>
      <ChatLocale locale={locale} catalog={catalog} tags={tags}>
        <Slot name={root} context={{}} />
        <Toaster
          close={tr("Dismiss notification")}
          notifications={tr("Notifications")}
        />
      </ChatLocale>
    </Context.Provider>
  );
}

// Render bundled Iconify glyphs as inert mask images.
export function Icon({
  glyph,
  size = 17,
}: {
  glyph: { body: string; width?: number; height?: number };
  size?: number;
}) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${glyph.width ?? 16} ${glyph.height ?? 16}">${glyph.body}</svg>`;
  const mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / contain no-repeat`;
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-block",
        flex: "none",
        width: size,
        height: size,
        background: "currentColor",
        WebkitMask: mask,
        mask,
      }}
    />
  );
}
