import type { ComponentType } from "react";
import type { Selection } from "./index";
export type Params = Readonly<Record<string, string | number>>;
export interface Route {
  page: string;
  params: Params;
}
export interface PageProps {
  params: Params;
  active: boolean;
  /** Existing settings slot used to mount an overlay on Inf 1.3.0. */
  legacyOverlay?: Selection;
}
interface Page {
  id: string;
  area: string;
  localOnly?: boolean;
  // Keep the visited page hidden when Back or Home removes its route.
  // The view still receives active=false and must drop transient secrets.
  keepMounted?: boolean;
  render: ComponentType<PageProps>;
  validate?: (params: Params) => boolean;
}
interface MenuItem {
  id: string;
  label: string;
  group?: string;
  icon?: { body: string; width?: number; height?: number };
  page: string;
  order?: number;
  /** A 1.3.0 view cannot add a slot on replacement. Reuse its settings page. */
  legacyOverlay?: boolean;
}
export interface NavigationAPI {
  pages: {
    register(page: Page): string;
  };
  navigation: {
    defineArea(area: string): void;
    add(area: string, item: MenuItem): void;
  };
}

export interface Definitions {
  areas: string[];
  pages: Page[];
  items: (MenuItem & { area: string })[];
}
export const navigationSlot = "ui.navigation/v1";
export const pageSlot = (page: string) => `ui.page/${page}`;

// Setup is staged with the rest of the view. A rejected update cannot
// partially replace a page or publish a stray navigation item.
export function describePages(
  owner: string,
  definitions: Definitions,
  add: (name: string, view: ComponentType<PageProps>) => void,
): NavigationAPI {
  const local = (id: string) => {
    if (!/^[\w.-]+$/.test(id)) throw Error(`Invalid page or item ID: ${id}`);
    return `${owner}/${id}`;
  };
  return {
    pages: {
      register(page) {
        const id = local(page.id);
        add(pageSlot(id), page.render);
        definitions.pages.push({ ...page, id });
        return id;
      },
    },
    navigation: {
      defineArea(area) {
        if (definitions.areas.includes(area))
          throw Error(`Duplicate area: ${area}`);
        definitions.areas.push(area);
      },
      add(area, item) {
        const id = local(item.id);
        if (
          !definitions.pages.some(
            (page) => page.id === item.page && page.area === area,
          )
        ) {
          throw Error(`Unknown page in ${area}: ${item.page}`);
        }
        if (
          definitions.items.some(
            (entry) => entry.area === area && entry.id === id,
          )
        ) {
          throw Error(`Duplicate item: ${id}`);
        }
        definitions.items.push({ ...item, id, area });
      },
    },
  };
}
