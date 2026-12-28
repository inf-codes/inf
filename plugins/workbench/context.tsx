import { createContext, type ReactNode, use, useContext, useMemo } from "react";

export interface Selection {
  nodeId: string;
  id: string;
  subagent?: { turnId: string; id: string };
}

export interface Navigation {
  small?: boolean;
  selected: Selection | null;
  /** False when a page, drawer or full-width panel covers the chat. */
  chatVisible?: boolean;
  select(value: Selection | null): void;
  newChat?(nodeId?: string, projectId?: string): void;
  destination?: { nodeId?: string; projectId?: string };
  composerNode?: string;
  setComposerNode?(node: string): void;
  forget?(items: Selection[]): void;
  rightPanel?: string;
  showPanel?(id?: string): void;
  openSidebar(): void;
}

export const NavigationContext = createContext<Navigation | null>(null);

// Opening a side panel doesn't change the selected chat. Keep selection and
// visibility independent so a wide panel doesn't wake the editor or replies.
type ChatNavigation = Pick<
  Navigation,
  | "selected"
  | "select"
  | "newChat"
  | "destination"
  | "forget"
  | "showPanel"
  | "setComposerNode"
>;
const ChatContext = createContext<ChatNavigation | null>(null);
const VisibleContext = createContext<boolean | undefined>(undefined);

export function NavigationProvider({
  value,
  children,
}: {
  value: Navigation;
  children: ReactNode;
}) {
  const {
    selected,
    select,
    newChat,
    destination,
    forget,
    showPanel,
    setComposerNode,
    chatVisible,
  } = value;
  const chat = useMemo(
    () => ({
      selected,
      select,
      newChat,
      destination,
      forget,
      showPanel,
      setComposerNode,
    }),
    [
      selected,
      select,
      newChat,
      destination,
      forget,
      showPanel,
      setComposerNode,
    ],
  );
  return (
    <NavigationContext value={value}>
      <ChatContext value={chat}>
        <VisibleContext value={chatVisible}>{children}</VisibleContext>
      </ChatContext>
    </NavigationContext>
  );
}

export function useChatNavigation() {
  const navigation = use(ChatContext) ?? use(NavigationContext);
  if (!navigation) throw new Error("Missing workbench provider");
  return navigation;
}

export function useChatVisible() {
  return use(VisibleContext) ?? use(NavigationContext)?.chatVisible ?? true;
}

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
  to: Selection | null | number | { forget: Selection[] },
): History {
  const { items, cursor } = history;
  if (typeof to === "number") {
    const next = cursor + to;
    return next < 0 || next >= items.length ? history : { items, cursor: next };
  }
  if (to && "forget" in to) {
    const removed = (s: Selection | null) =>
      s && to.forget.some((v) => v.nodeId === s.nodeId && v.id === s.id);
    if (!items.some(removed)) return history;
    const retained = items.slice(0, cursor).filter((s) => !removed(s));
    const current = items[cursor];
    const after = items.slice(cursor + 1).filter((s) => !removed(s));
    if (removed(current)) {
      if (retained.at(-1) === null) retained.pop();
      if (after[0] === null) after.shift();
    }
    return {
      cursor: retained.length,
      items: [...retained, removed(current) ? null : current, ...after],
    };
  }
  const current = items[cursor];
  if (
    current?.nodeId === to?.nodeId &&
    current?.id === to?.id &&
    current?.subagent?.turnId === to?.subagent?.turnId &&
    current?.subagent?.id === to?.subagent?.id
  )
    return history;
  const next = [...items.slice(0, cursor + 1), to].slice(-100);
  return { items: next, cursor: next.length - 1 };
}
