import { useSyncExternalStore } from "react";
import { Slot } from "./index";
import {
  type Definitions,
  type Params,
  pageSlot,
  type Route,
} from "./page-definitions";

export {
  type Definitions,
  describePages,
  type NavigationAPI,
  navigationSlot,
  type PageProps,
} from "./page-definitions";

type Page = Definitions["pages"][number];
type MenuItem = Definitions["items"][number];

interface Panel {
  items: MenuItem[];
  routes: readonly Route[];
  mounted: readonly Route[];
}
const empty: Panel = { items: [], routes: [], mounted: [] };

function accepts(page: Page, params: Params) {
  try {
    return page.validate ? page.validate(params) : !Object.keys(params).length;
  } catch {
    // Invalid parameters in one extension cannot take down its host panel.
    return false;
  }
}

// Histories are scoped to this client session and area, independent of the
// server cursor. Keep page identities stable across view updates.
export class PageHistory {
  readonly #panels = new Map<string, Panel>();
  readonly #pages = new Map<string, Page>();
  readonly #subscriptions = new Set<() => void>();

  constructor(private readonly local: boolean) {}

  subscribe = (notify: () => void) => {
    this.#subscriptions.add(notify);
    return () => this.#subscriptions.delete(notify);
  };

  get(area: string) {
    return this.#panels.get(area) ?? empty;
  }

  // A retained page is not a Back destination. Keep one instance per page
  // in stable DOM order, replacing its parameters on an explicit reopen.
  #mounted(name: string, routes: readonly Route[]) {
    const mounted = new Map<string, Route>();
    for (const route of this.get(name).mounted) {
      const page = this.#pages.get(route.page);
      if (
        page?.keepMounted &&
        page.area === name &&
        accepts(page, route.params)
      )
        mounted.set(route.page, route);
    }
    for (const route of routes) mounted.set(route.page, route);
    return [...mounted.values()];
  }

  reconcile(sources: Definitions[]) {
    const areas = new Set(sources.flatMap((source) => source.areas));
    this.#pages.clear();
    for (const page of sources.flatMap((source) => source.pages)) {
      if (areas.has(page.area) && (!page.localOnly || this.local))
        this.#pages.set(page.id, page);
    }
    const items = sources
      .flatMap((source) => source.items)
      .filter((item) => this.#pages.has(item.page))
      .sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id),
      );
    for (const name of this.#panels.keys()) {
      if (!areas.has(name)) this.#panels.delete(name);
    }
    for (const name of areas) {
      const routes = this.get(name).routes.filter((route) => {
        const page = this.#pages.get(route.page);
        return page && page.area === name && accepts(page, route.params);
      });
      this.#panels.set(name, {
        items: items.filter((item) => item.area === name),
        routes,
        mounted: this.#mounted(name, routes),
      });
    }
    for (const notify of this.#subscriptions) notify();
  }

  canOpen(name: string, page: string) {
    return this.#pages.get(page)?.area === name;
  }

  open(name: string, page: string, params: Params) {
    // Resolve against the live registry even when the caller awaited a long
    // RPC and the destination has since been replaced or disabled.
    const target = this.#pages.get(page);
    if (!target || target.area !== name)
      throw Error(`Page unavailable: ${page}`);
    if (!accepts(target, params)) throw Error(`Invalid parameters for ${page}`);
    const previous = this.get(name).routes.filter(
      (route) => route.page !== page,
    );
    this.set(name, [...previous, { page, params: { ...params } }]);
  }

  set(name: string, routes: readonly Route[]) {
    const panel = this.#panels.get(name);
    if (!panel) return;
    this.#panels.set(name, {
      ...panel,
      routes,
      mounted: this.#mounted(name, routes),
    });
    for (const notify of this.#subscriptions) notify();
  }
}

export function useNavigationArea(name: string, history: PageHistory) {
  const snapshot = () => history.get(name);
  const panel = useSyncExternalStore(history.subscribe, snapshot, snapshot);
  return {
    ...panel,
    activeId: panel.routes.at(-1)?.page,
    canOpen: (page: string) => history.canOpen(name, page),
    open: (page: string, params: Params = {}) =>
      history.open(name, page, params),
    back: () => history.set(name, history.get(name).routes.slice(0, -1)),
    clear: () => history.set(name, []),
  };
}

export type Area = ReturnType<typeof useNavigationArea>;

// Only visited pages are mounted. The active flag lets a plugin pause its
// queries while retaining draft fields, pagination and scroll positions.
export function PageOutlet({
  area,
  visible = true,
}: {
  area: Area;
  visible?: boolean;
}) {
  return area.mounted.map(({ page, params }) => {
    const active = visible && area.activeId === page;
    return (
      <div key={page} style={{ display: active ? "contents" : "none" }}>
        <Slot name={pageSlot(page)} context={{ params, active }} />
      </div>
    );
  });
}
