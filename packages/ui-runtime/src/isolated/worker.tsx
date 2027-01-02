// The whole module, including React, lives in an opaque-origin worker. Never
// import a client, a host view, the desktop bridge or a DOM implementation.
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { type Catalog, I18nContext, translator, useI18n } from "../i18n";
import type { Area, PageProps, View } from "../index";
import { type Definitions, describePages } from "../page-definitions";
import { renderRoot } from "./renderer";

type Props = Record<string, unknown>;
type Component = React.ComponentType<Props>;
const components = new Map<string, Component>();
const roots = new Map<number, ReturnType<typeof renderRoot>>();
const listeners = new Set<() => void>();
const pending = new Map<
  number,
  { resolve(value: unknown): void; reject(reason: Error): void }
>();
const definitions: Definitions = { areas: [], pages: [], items: [] };
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};
let host: MessagePort;
let owner: string;
let locale = "en";
let catalog: Catalog = {};
let state: unknown;
let panels: Record<
  string,
  Pick<Area, "activeId" | "items" | "routes" | "mounted"> & {
    available: string[];
  }
> = {};
let next = 0;
const empty = {
  routes: [],
  mounted: [],
  items: [],
  activeId: undefined,
  available: [] as string[],
};
const send = (data: Props) => host.postMessage(JSON.stringify(data));
const fail = () => send({ type: "failed" });

function plugin(id: string, method: string, params: Props = {}) {
  if (id !== owner || pending.size >= 16)
    return Promise.reject(Error("Permission denied"));
  const request = ++next;
  return new Promise((resolve, reject) => {
    pending.set(request, { resolve, reject });
    send({ type: "rpc", request, method, params });
  });
}

function useCore() {
  const snapshot = React.useSyncExternalStore(subscribe, () => state);
  return { state: snapshot, plugin };
}

function useArea(area: string): Area {
  const current = React.useSyncExternalStore(
    subscribe,
    () => panels[area] ?? empty,
  );
  const own = (page: string) =>
    definitions.pages.find((p) => p.id === page && p.area === area);
  return {
    ...current,
    canOpen: (page) => current.available.includes(page),
    open(page, params = {}) {
      const known = own(page);
      if (
        !known ||
        !current.available.includes(page) ||
        !(known.validate ? known.validate(params) : !Object.keys(params).length)
      )
        throw Error("Unknown page or invalid parameters");
      send({ type: "navigate", action: "open", area, page, params });
    },
    back: () => send({ type: "navigate", action: "back", area }),
    clear: () => send({ type: "navigate", action: "clear", area }),
  };
}

function Slot({ name, context }: { name: string; context: Props }) {
  const Component = components.get(name);
  return Component ? <Component {...context} /> : null;
}

function PageOutlet({
  area,
  visible = true,
}: {
  area: Area;
  visible?: boolean;
}) {
  return area.mounted.map(({ page, params }) => {
    const active = visible && page === area.activeId;
    return (
      <div key={page} hidden={!active}>
        <Slot name={`ui.page/${page}`} context={{ active, params }} />
      </div>
    );
  });
}

Object.assign(globalThis, {
  __infModules: {
    react: React,
    "react/jsx-runtime": jsx,
    "@inf.codes/ui-runtime": {
      defineView: (setup: View) => setup,
      useArea,
      useCore,
      translator,
      useI18n,
      Slot,
      PageOutlet,
      chatSelectionSlot: "chat.selection.actions/v1",
    },
    "@inf.codes/ui/components/button": {
      Button: (props: Props) => <button {...props} type="button" />,
    },
  },
});

function register(id: string) {
  owner = id;
  const slots: string[] = [];
  function add(name: string, render: Component) {
    if (components.has(name)) throw Error("Duplicate contribution");
    components.set(name, render);
  }
  const setup = (globalThis as typeof globalThis & { __infSetup: View })
    .__infSetup;
  setup({
    i18n: {
      register(messages) {
        catalog = messages;
      },
    },
    slots: {
      add(name, render) {
        slots.push(name);
        add(name, render as Component);
      },
    },
    ...describePages(owner, definitions, (name, render) => {
      add(name, (props) =>
        React.createElement(render, props as unknown as PageProps),
      );
    }),
  });
  const { areas, pages, items } = definitions;
  send({
    type: "ready",
    // Only the language tags and public menu labels cross this boundary.
    locales: Object.fromEntries(
      Object.entries(catalog).map(([tag, messages]) => [
        tag,
        Object.fromEntries(
          items.flatMap(({ id }) => {
            const key = "navigation." + id.slice(owner.length + 1);
            return messages[key] ? [[key, messages[key]]] : [];
          }),
        ),
      ]),
    ),
    areas,
    items,
    slots,
    pages: pages.map(({ id, area, keepMounted, localOnly, validate }) => ({
      id,
      area,
      keepMounted,
      localOnly,
      params: !!validate,
    })),
  });
}

function ViewLanguage({ children }: { children: React.ReactNode }) {
  const current = React.useSyncExternalStore(subscribe, () => locale);
  const value = React.useMemo(() => ({ locale: current, catalog }), [current]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

function mount(id: number, name: string, props: Props) {
  const Component = components.get(name);
  if (!Component) throw Error("Unknown view");
  let root = roots.get(id);
  if (!root) {
    root = renderRoot((tree) => send({ type: "tree", id, tree }), fail);
    roots.set(id, root);
  }
  const action = (name: string, value?: string) =>
    send({ type: "action", id, name, value });
  if (props.dismiss) props.dismiss = () => action("dismiss");
  if (props.openSidebar) props.openSidebar = () => action("openSidebar");
  if (props.insertText)
    props.insertText = (text: string) => {
      action("insertText", text);
      return true;
    };
  if (props.openChat)
    props.openChat = (chat: string) => action("openChat", chat);
  if (props.rightPanel) {
    const panel = props.rightPanel as Props;
    panel.show = (target?: string) => action("panel", target);
  }
  if (props.bottomPanel) {
    const panel = props.bottomPanel as Props;
    panel.show = (target?: string) => action("bottomPanel", target);
  }
  root.render(
    <ViewLanguage>
      <Component {...props} />
    </ViewLanguage>,
  );
}

self.onmessage = ({ ports }) => {
  self.onmessage = null;
  host = ports[0];
  host.onmessage = ({ data }) => {
    try {
      switch (data.type) {
        case "init":
          register(data.id);
          break;
        case "ping":
          send({ type: "pong" });
          break;
        case "state":
          locale = data.locale ?? "en";
          state = data.state;
          panels = data.panels;
          for (const notify of listeners) notify();
          break;
        case "mount":
          mount(data.id, data.name, data.props);
          break;
        case "unmount":
          roots.get(data.id)?.render(null);
          roots.delete(data.id);
          break;
        case "event":
          roots.get(data.id)?.dispatch(data.key, data.event);
          break;
        case "reply": {
          const callback = pending.get(data.request);
          pending.delete(data.request);
          if (data.error) callback?.reject(Error(data.error));
          else callback?.resolve(data.result);
          break;
        }
      }
    } catch {
      fail();
    }
  };
};
