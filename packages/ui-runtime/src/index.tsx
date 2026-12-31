import {
  Component,
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import {
  type Chat,
  type Client,
  errorMessage,
  type Project,
  type Workspace,
} from "./client";

export * from "./client";
export * from "./updates";

import type { LocalViews } from "./updates";

/** Shared context for the workbench v1 slots. */
export interface Selection {
  project?: Project;
  workspace?: Workspace;
  chat?: Chat;
  openChat(id: string): void;
  openRepository(): void;
}

interface ViewAPI {
  slots: {
    add<P extends object>(name: string, view: ComponentType<P>): void;
  };
}
export type View = (api: ViewAPI) => void;

export const defineView = (setup: View) => setup;

const root = "app.root/v1";
type Contribution = { id: string; key: number; View: ComponentType<object> };
type Contributions = ReadonlyMap<string, Contribution>;
const empty: readonly Contribution[] = [];

export class Registry {
  readonly #requiredRoot: string;
  readonly #slots = new Map<string, Contribution[]>();
  readonly #installed = new Map<string, Contributions>();
  readonly #listeners = new Set<() => void>();
  readonly #failed = new WeakSet<Contributions>();
  #nextKey = 0;
  onRenderError?: (id: string) => void;

  constructor(requiredRoot: string) {
    this.#requiredRoot = requiredRoot;
  }

  #stage(id: string, setup: View): Contributions {
    const pending = new Map<string, Contribution>();
    const key = this.#nextKey++;
    setup({
      slots: {
        add: (name, view) => {
          if (name === root && id !== this.#requiredRoot) {
            throw Error(`The root slot belongs to ${this.#requiredRoot}`);
          }
          if (pending.has(name)) throw Error(`Duplicate slot: ${id}/${name}`);
          pending.set(name, { id, key, View: view as ComponentType<object> });
        },
      },
    });
    if (id === this.#requiredRoot && !pending.has(root)) {
      throw Error("Missing required root view");
    }
    // A retained setup callback cannot mutate the published slot set.
    return new Map(pending);
  }

  #publish(id: string, views: Contributions) {
    for (const [name, contribution] of views) {
      const current = this.get(name);
      this.#slots.set(
        name,
        this.#installed.has(id)
          ? current.map((item) => (item.id === id ? contribution : item))
          : [...current, contribution],
      );
    }
    this.#installed.set(id, views);
    // Publish all slot changes before notifying the first React subscriber.
    for (const notify of this.#listeners) notify();
  }

  register = (id: string, setup: View) => {
    if (this.#installed.has(id)) throw Error(`Duplicate UI plugin: ${id}`);
    this.#publish(id, this.#stage(id, setup));
  };

  replace = (id: string, setup: View): (() => void) => {
    const previous = this.#installed.get(id);
    if (!previous) throw Error(`Unknown UI plugin: ${id}`);
    const next = this.#stage(id, setup);
    if (
      next.size !== previous.size ||
      [...next.keys()].some((slot) => !previous.has(slot))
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
  return { ...connection, call: client.call, plugin: client.plugin };
}

export function useViews() {
  return useSession().views;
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

export function Slot<P extends object>({
  name,
  context,
}: {
  name: string;
  context: P;
}) {
  const { registry } = useSession();
  const snapshot = () => registry.get(name);
  const views = useSyncExternalStore(registry.subscribe, snapshot, snapshot);
  return views.map((view) => (
    <Boundary
      key={view.key}
      plugin={view.id}
      onError={() => registry.reportRenderError(name, view)}
    >
      <view.View {...context} />
    </Boundary>
  ));
}

export function Runtime(session: Session) {
  if (!session.registry.get(root).length)
    throw Error("Missing required root view");
  return (
    <Context.Provider value={session}>
      <Slot name={root} context={{}} />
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
