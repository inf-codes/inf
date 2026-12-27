import { createContext, useContext } from "react";

export interface Selection {
  nodeId: string;
  id: string;
}

export interface Navigation {
  selected: Selection | null;
  select(value: Selection | null): void;
  openSidebar(): void;
}

export const NavigationContext = createContext<Navigation | null>(null);

export function useWorkbench() {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error("Missing workbench provider");
  return navigation;
}

export interface History {
  items: (Selection | null)[];
  cursor: number;
}

export const initialHistory: History = { items: [null], cursor: 0 };

export function navigate(
  history: History,
  to: Selection | null | number,
): History {
  const { items, cursor } = history;
  if (typeof to === "number") {
    const next = cursor + to;
    return next < 0 || next >= items.length ? history : { items, cursor: next };
  }
  if (items[cursor]?.nodeId === to?.nodeId && items[cursor]?.id === to?.id)
    return history;
  const next = [...items.slice(0, cursor + 1), to].slice(-100);
  return { items: next, cursor: next.length - 1 };
}
