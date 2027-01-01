import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  House,
  PanelLeft,
  Plus,
  X,
} from "@inf.codes/ui/components/icons";
import { Mascot } from "@inf.codes/ui/components/mascot";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import { TooltipProvider } from "@inf.codes/ui/components/tooltip";
import {
  type Chat,
  defineView,
  errorMessage,
  Icon,
  PageOutlet,
  Slot,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  type CSSProperties,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ActivityButton } from "./activity";
import { usePreferences } from "./preferences";
import { ToolRail } from "./rail";
import { RightPanel, useHistory, usePanelWidth } from "./sidebar";
import type { Selection } from "./slots";

const draftId = (workspaceId?: string) => `draft:${workspaceId ?? ""}`;

function Workbench() {
  const { t: tr } = useI18n("ui");
  const { state, selected: peer, error, selectNode, plugin } = useCore();
  const node = state?.identity.nodeId ?? "";
  const [selection, select] = useState<Record<string, string>>({});
  const [openingOn, setOpening] = useState<string>();
  const current = selection[peer ?? ""];
  const selected =
    state && !state.chats.length && !current?.startsWith("draft:")
      ? draftId()
      : current;
  const opening = openingOn === node;
  const [pinned, setPinned] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [failure, setFailure] = useState("");
  const activeDraft = useRef<string>("");
  usePreferences();
  const [panels, showPanel] = useState(() => new Map<string, string>());
  const [panelSpace, setPanelSpace] = useState<number>();
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const update = () => {
      // Measure the full frame. Opening the list must not affect its own breakpoint.
      if (node.clientWidth) setPanelSpace(node.clientWidth);
    };
    const observer = new ResizeObserver(update);
    observer.observe(node);
    update();
    return () => observer.disconnect();
  }, []);
  const screens = useArea("workbench.pages/v1");
  const pages = useArea("workbench.sidebar.pages/v1");
  const route = pages.routes.at(-1);
  const groups = [
    ...new Set(pages.items.map((item) => item.group ?? item.label)),
  ];
  const selectedPage = [...pages.routes]
    .reverse()
    .find(({ page }) => pages.items.some((item) => item.page === page));
  const group = pages.items.find(
    (item) => item.page === selectedPage?.page,
  )?.group;

  const pending =
    state &&
    selected?.startsWith("draft:") &&
    (selected === draftId() ||
      state.workspaces.some((ws) => draftId(ws.id) === selected));
  const draft = pending
    ? {
        id: selected,
        workspaceId: selected.slice("draft:".length) || undefined,
      }
    : undefined;
  const scope = draft ? `${node}:${draft.id}` : "";
  activeDraft.current = scope;
  const chat = draft
    ? undefined
    : (state?.chats.find((c) => c.id === selected) ??
      state?.chats.filter((c) => !c.archived).at(-1) ??
      state?.chats.at(-1));
  const workspace = state?.workspaces.find(
    (ws) => ws.id === (draft?.workspaceId ?? chat?.workspaceId),
  );
  const project = state?.projects.find((p) => p.id === workspace?.projectId);
  const history = useHistory(
    peer,
    draft?.id ?? chat?.id,
    state
      ? [
          ...state.chats.map((c) => c.id),
          draftId(),
          ...state.workspaces.map((ws) => draftId(ws.id)),
        ]
      : [],
  );
  useEffect(() => {
    if (!chat || selected === chat.id) return;
    // A notification can open a specific chat as the new node mounts.
    // Apply the fallback only if the selection still matches this render.
    const key = peer ?? "";
    select((all) => (all[key] === current ? { ...all, [key]: chat.id } : all));
  }, [chat, current, selected, peer]);

  function closeDrawer() {
    setDrawerOpen(false);
  }
  function toggle() {
    setNavigation((current) => !current);
  }
  function showChats() {
    screens.clear();
    pages.clear();
    setNavigation(true);
  }

  async function openChat(
    id: string,
    target: string | null = peer,
    commit?: () => void,
  ) {
    setFailure("");
    select((all) => ({ ...all, [target ?? ""]: id }));
    try {
      if (target !== peer) await selectNode(target);
      commit?.();
      setOpening(undefined);
      closeDrawer();
    } catch (reason) {
      setFailure(errorMessage(reason));
    }
  }
  function travel(step: typeof history.back) {
    if (step) void openChat(step.target.id, step.target.peer, step.commit);
  }
  function openRepository() {
    setOpening(node);
    closeDrawer();
  }
  function newChat(workspaceId?: string, target: string | null = peer) {
    void openChat(draftId(workspaceId), target);
  }
  async function createChat(operationId: string) {
    if (!draft || activeDraft.current !== scope)
      throw Error("The draft destination changed.");
    select((all) => ({ ...all, [peer ?? ""]: draft.id }));
    const data = { operationId, title: "New chat" };
    if (draft.workspaceId)
      return plugin<Chat>("inf.projects", "chat", {
        ...data,
        workspaceId: draft.workspaceId,
      });
    const { chat } = await plugin<{ chat: Chat }>("inf.projects", "open", {
      ...data,
      scratch: true,
    });
    return chat;
  }
  const panelKey = JSON.stringify([
    state?.identity.networkId,
    node,
    chat?.id ?? draft?.id,
  ]);
  const activePanel = screens.activeId ? undefined : panels.get(panelKey);
  const { width, gap, divider, narrow, drawer, sheetWidth, splitSpace } =
    usePanelWidth(!!activePanel, panelSpace);
  const visible = drawer ? drawerOpen : pinned;
  const setNavigation = drawer ? setDrawerOpen : setPinned;
  const available = splitSpace - (visible && !drawer ? width : 0);
  const context: Selection = {
    project,
    workspace,
    chat,
    draft,
    createChat: draft ? createChat : undefined,
    openChat,
    newChat,
    openRepository,
    closeRepository: () => setOpening(undefined),
    openSidebar: showChats,
    rightPanel: {
      active: activePanel,
      compact: available < 680,
      show(id) {
        if (id) {
          screens.clear();
          closeDrawer();
        }
        showPanel((previous) => {
          const next = new Map(previous);
          next.delete(panelKey);
          if (id) next.set(panelKey, id);
          if (next.size > 128) next.delete(next.keys().next().value ?? "");
          return next;
        });
      },
    },
  };

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          '[role="dialog"]:not([data-ending-style]), [role="menu"]:not([data-ending-style])',
        )
      )
        return;

      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "n" && !event.shiftKey) {
        event.preventDefault();
        screens.clear();
        pages.clear();
        newChat(workspace?.id);
        return;
      }
      if (drawer && command && event.key.toLowerCase() === "k") {
        event.preventDefault();
        showChats();
        requestAnimationFrame(() =>
          window.dispatchEvent(new CustomEvent("inf:search-chats")),
        );
        return;
      }
      if (screens.activeId) return;
      if (event.key === "Escape") {
        closeDrawer();
        setOpening(undefined);
        return;
      }
      if (command && event.key.toLowerCase() === "b") toggle();
      else if (
        (command && event.key === "[") ||
        (event.altKey && event.key === "ArrowLeft")
      )
        travel(history.back);
      else if (
        (command && event.key === "]") ||
        (event.altKey && event.key === "ArrowRight")
      )
        travel(history.forward);
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  useEffect(() => {
    // When the right panel needs more room, move Chats into a drawer without
    // changing whether the user had pinned the list on a wide layout.
    if (!drawer) setDrawerOpen(false);
    if (route) setNavigation(true);
  }, [drawer, route, setNavigation]);
  // React otherwise remounts every sidebar plugin when it moves between
  // the desktop rail and the compact sheet. Keep one stable portal target.
  const [sidebar] = useState(() => {
    if (typeof document === "undefined") return null;
    const host = document.createElement("div");
    host.style.display = "contents";
    return host;
  });
  const mountSidebar = useCallback(
    (el: HTMLDivElement | null) => {
      if (el && sidebar) el.appendChild(sidebar);
    },
    [sidebar],
  );
  const panel = (
    <>
      {/* Sidebar pages share the selected node with chat navigation. */}
      {group && (
        <nav
          aria-label={group}
          className="mx-3 mt-3 flex flex-none gap-2 border-b border-line"
        >
          {pages.items
            .filter((item) => item.group === group)
            .map((item) => (
              <Button
                variant="ghost"
                key={item.id}
                className="rounded-none border-b-2 border-transparent py-2 aria-[current=page]:border-b-brand aria-[current=page]:text-brand"
                aria-current={item.page === pages.activeId ? "page" : undefined}
                onClick={() => pages.open(item.page)}
              >
                {item.label}
              </Button>
            ))}
        </nav>
      )}
      <Fragment key={node}>
        <div className={route ? "hidden" : "contents"}>
          <Slot name="workbench.sidebar/v1" context={context} />
        </div>
        <PageOutlet area={pages} visible={visible && !screens.activeId} />
      </Fragment>
    </>
  );
  const container = sidebar ? (
    <div className="contents" ref={mountSidebar} />
  ) : (
    panel
  );
  const title = opening
    ? tr("Open repository")
    : draft
      ? tr("New chat")
      : (chat?.title ?? tr("Workspace"));
  const turn = chat
    ? state?.turns.filter((item) => item.chatId === chat.id).at(-1)
    : undefined;
  const face =
    turn?.status === "running"
      ? "coding"
      : turn?.status === "waiting_for_input"
        ? "waiting"
        : turn?.status === "completed"
          ? "done"
          : turn?.status === "failed"
            ? "error"
            : "idle";
  return (
    <TooltipProvider delay={350}>
      <div
        className="workbench"
        style={
          {
            "--list": `${width}px`,
            "--division-gap": `${gap}px`,
          } as CSSProperties
        }
      >
        <ToolRail>
          <ActivityButton
            icon={House}
            active={!screens.activeId && !route}
            label={tr("Chats")}
            onClick={() => {
              if (screens.activeId) {
                screens.clear();
                return;
              }
              if (drawer || route || !state?.projects.length) showChats();
              else newChat(workspace?.id);
            }}
          />
          <Slot
            name="workbench.node/v1"
            context={{
              closeDrawer,
              openDrawer: () => {
                screens.clear();
                setNavigation(true);
              },
            }}
          />
          {groups.map((label) => {
            const items = pages.items.filter(
              (item) => (item.group ?? item.label) === label,
            );
            const current = items.some(
              (item) => item.page === selectedPage?.page,
            );
            const icon = items[0].icon;
            return (
              <Button
                key={items[0].id}
                data-rail-key={items[0].id}
                aria-current={current && !screens.activeId ? "page" : undefined}
                aria-label={label}
                title={label}
                variant="ghost"
                size="icon"
                className="relative isolate size-11 rounded-xl text-muted-foreground aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground md:size-9 md:rounded-lg"
                onClick={() => {
                  screens.clear();
                  if (!current) pages.open(items[0].page);
                  setNavigation(true);
                }}
              >
                {icon ? <Icon glyph={icon} size={18} /> : label.slice(0, 1)}
              </Button>
            );
          })}
          <Slot name="workbench.tools/v1" context={context} />
        </ToolRail>
        <PageOutlet area={screens} />
        <Slot name="workbench.overlay/v1" context={context} />
        <main
          hidden={!!screens.activeId}
          className="[&:not([hidden])]:contents"
        >
          <header className="workspace-titlebar" data-tauri-drag-region="">
            <fieldset
              aria-label={tr("Chat navigation")}
              className="workspace-navigation"
              data-tauri-drag-region=""
              data-sidebar={visible && !drawer}
            >
              {!narrow && (
                <>
                  <ActivityButton
                    compact
                    label={tr("Go back")}
                    onClick={() => travel(history.back)}
                    disabled={!history.back}
                    icon={ArrowLeft}
                  />
                  <ActivityButton
                    compact
                    label={tr("Go forward")}
                    onClick={() => travel(history.forward)}
                    disabled={!history.forward}
                    icon={ArrowRight}
                  />
                </>
              )}
              <ActivityButton
                compact
                icon={PanelLeft}
                label={tr("Toggle sidebar")}
                onClick={toggle}
              />
            </fieldset>
            <div
              className="flex min-w-0 flex-1 items-center gap-1 self-stretch px-1 max-[420px]:gap-0 max-[420px]:px-0 md:px-3"
              data-tauri-drag-region=""
            >
              {chat &&
                !opening &&
                state?.messages.some((m) => m.chatId === chat.id) && (
                  <Mascot compact face={face} />
                )}
              <h1
                className="truncate text-sm font-medium"
                title={title}
                dir="auto"
                data-tauri-drag-region=""
              >
                {title}
              </h1>
              {chat && !opening && (
                <Slot name="workbench.header.actions/v1" context={context} />
              )}
              <span className="flex-1" data-tauri-drag-region="" />
              {workspace && !opening && (
                <Slot name="workbench.header.trailing/v1" context={context} />
              )}
              {workspace && (
                <ActivityButton
                  compact
                  icon={Plus}
                  label={tr("New chat in {name}", {
                    name: project?.name ?? workspace.path,
                  })}
                  onClick={() => newChat(workspace.id)}
                />
              )}
            </div>
          </header>
          <div ref={frame} className="workspace-panels">
            {sidebar && createPortal(panel, sidebar)}
            {drawer ? (
              <Sheet
                open={visible && !screens.activeId}
                onOpenChange={setNavigation}
              >
                <SheetContent
                  side="left"
                  showCloseButton={false}
                  className="gap-0 border-border bg-sidebar pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] in-data-[mobile-app]:pb-0 data-[side=left]:w-[min(90%,22rem)]"
                >
                  <div className="flex items-center justify-between border-b border-border px-3 py-1">
                    <SheetTitle>
                      {route ? (group ?? tr("Workspace")) : tr("Chats")}
                    </SheetTitle>
                    <SheetClose
                      aria-label={tr("Close sidebar")}
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-10"
                        />
                      }
                    >
                      <X />
                    </SheetClose>
                  </div>
                  <SheetDescription className="sr-only">
                    {tr("Chat history across devices")}
                  </SheetDescription>
                  <aside
                    aria-label={tr("Chats")}
                    className="flex min-h-0 flex-1 flex-col"
                  >
                    {container}
                  </aside>
                </SheetContent>
              </Sheet>
            ) : (
              <aside
                aria-label={tr("Chats")}
                className="workspace-sidebar"
                hidden={!visible}
              >
                {container}
                {divider}
              </aside>
            )}
            <div className="flex min-h-0 min-w-0 flex-1">
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {(error || failure) && (
                  <div
                    role="alert"
                    className="wrap-anywhere px-5 py-3 text-danger"
                  >
                    {failure || error}
                  </div>
                )}
                {(chat || draft) && (
                  <div
                    data-chat-pane=""
                    className="workspace-editor relative flex min-h-0 min-w-0 flex-1 flex-col [&[hidden]]:hidden"
                  >
                    <Slot name="workbench.main/v1" context={context} />
                  </div>
                )}
                {state && opening && (
                  <Slot name="workbench.blank/v1" context={context} />
                )}

                <Slot name="workbench.bottom/v1" context={context} />
              </div>
              <RightPanel
                context={context}
                available={available}
                sheetWidth={sheetWidth}
                gap={gap}
                division={drawer && gap ? width : undefined}
              />
            </div>
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}
export default defineView((ui) => {
  ui.navigation.defineArea("workbench.pages/v1");
  ui.navigation.defineArea("workbench.sidebar.pages/v1");
  ui.slots.add("app.root/v1", Workbench);
});
