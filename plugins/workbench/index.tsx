import { useTranslation } from "@inf.codes/i18n";
import {
  navigateBack,
  navigateTo,
  type Plugin,
  type PluginContext,
  PluginSlot,
  Slot,
  useBuiltinPages,
  useRoute,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  House,
  PanelLeft,
  X,
} from "@inf.codes/ui/components/icons";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import { Toaster } from "@inf.codes/ui/components/toast";
import { TooltipProvider } from "@inf.codes/ui/components/tooltip";
import {
  Activity,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ActivityButton } from "./activity";
import { ChatTools } from "./chat-tools";
import {
  initialHistory,
  type Navigation,
  NavigationProvider,
  navigate,
} from "./context";
import { FooterHost } from "./footer";
import { SidebarResize } from "./sidebar-resize";

const mobile =
  typeof window !== "undefined"
    ? window.matchMedia("(max-width: 767px)")
    : null;
const compact =
  typeof window !== "undefined"
    ? window.matchMedia("(max-width: 1023px)")
    : null;
function subscribeViewport(notify: () => void) {
  mobile?.addEventListener("change", notify);
  compact?.addEventListener("change", notify);
  return () => {
    mobile?.removeEventListener("change", notify);
    compact?.removeEventListener("change", notify);
  };
}

// Keep a live document mounted on collapse, without a second commit after
// every panel change. A different panel replaces the retained one.
function panelState(
  current: { open?: string; retained?: string },
  id: string | undefined,
) {
  return current.open === id
    ? current
    : { open: id, retained: id ?? current.retained };
}

function useExpandedPanel(active: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  const subscribe = useCallback(
    (notify: () => void) => {
      // The browser owns its local expansion state and the CSS already uses
      // this attribute to cover the editor. Observe only that explicit signal.
      const browser =
        active && panel.current?.querySelector(":scope > [data-browser]");
      if (!browser) return () => {};
      const observer = new MutationObserver(notify);
      observer.observe(browser, { attributeFilter: ["data-expanded"] });
      return () => observer.disconnect();
    },
    [active],
  );
  const expanded = useSyncExternalStore(
    subscribe,
    () =>
      active &&
      !!panel.current?.querySelector(
        ':scope > [data-browser][data-expanded="true"]',
      ),
    () => false,
  );
  return { panel, expanded };
}

function BuiltinPage({ id, active }: { id: string; active: boolean }) {
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  // Keep the user's place without mounting every optional page on startup.
  if (!active && !visited) return null;
  return (
    <Activity mode={active ? "visible" : "hidden"}>
      <Slot name={`page.${id}`} builtin={id} />
    </Activity>
  );
}

function Workbench({ state }: PluginContext) {
  const { t } = useTranslation("workbench");
  const [history, go] = useReducer(navigate, initialHistory);
  const [destination, setDestination] = useState<Navigation["destination"]>();
  const { active: settings } = useSettings();
  const route = useRoute();
  const pluginDetail = route.startsWith("/plugins/");
  const pages = useBuiltinPages().filter(
    (id) => id !== "plugins" && id !== "settings",
  );
  const standalone = pages.find((id) => route === `/${id}`);
  const page = settings
    ? "settings"
    : route === "/plugins" || pluginDetail
      ? "plugins"
      : standalone;
  const [{ open: rightPanel, retained }, showPanel] = useReducer(
    panelState,
    {},
  );
  const viewport = useSyncExternalStore(
    subscribeViewport,
    () =>
      mobile?.matches
        ? "small"
        : rightPanel && !page && compact?.matches
          ? "compact"
          : "wide",
    () => "wide",
  );
  const small = viewport === "small";
  const narrow = viewport !== "wide";
  const back = pluginDetail
    ? "/plugins"
    : small && settings && route !== "/settings"
      ? "/settings"
      : "/";
  useEffect(() => {
    if (!page && state.catalog.get(route.slice(1))?.status === "disabled") {
      navigateTo("/", true);
    }
  }, [page, route, state.catalog]);
  useEffect(() => {
    if (page) setDrawer(false);
    const leavePage = (event: KeyboardEvent) => {
      if (
        page &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !document.querySelector('[role="dialog"]')
      ) {
        event.preventDefault();
        navigateBack(back);
      }
    };
    window.addEventListener("keydown", leavePage);
    return () => window.removeEventListener("keydown", leavePage);
  }, [page, back]);
  useEffect(() => {
    if (rightPanel && state.catalog.get(rightPanel)?.status !== "enabled")
      showPanel(undefined);
  }, [rightPanel, state.catalog]);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const sidebar = state.catalog.get("chat-list")?.status === "enabled";
  const visible = sidebar && (narrow ? drawer : !collapsed);
  const activePanel = page ? undefined : rightPanel;
  const { panel, expanded } = useExpandedPanel(
    activePanel === "browser" && !small,
  );
  const chatVisible =
    !page && !(narrow && visible) && !(rightPanel && small) && !expanded;
  const actions = useMemo<
    Pick<
      Navigation,
      "newChat" | "select" | "forget" | "openSidebar" | "showPanel"
    >
  >(
    () => ({
      showPanel,
      newChat(nodeId, projectId) {
        if (mobile?.matches) showPanel(undefined);
        setDestination({ nodeId, projectId });
        go(null);
        setDrawer(false);
      },
      forget(items) {
        go({ forget: items });
      },
      select(to) {
        if (mobile?.matches) showPanel(undefined);
        go(to);
        setDrawer(false);
      },
      openSidebar() {
        setDrawer(true);
        setCollapsed(false);
      },
    }),
    [],
  );
  const selected = history.items[history.cursor];
  const [composerNode, setComposerNode] = useState<string>();
  const value = useMemo<Navigation>(
    () => ({
      ...actions,
      small,
      selected,
      destination,
      composerNode,
      setComposerNode,
      rightPanel: activePanel,
      chatVisible,
    }),
    [
      actions,
      small,
      selected,
      destination,
      activePanel,
      chatVisible,
      composerNode,
    ],
  );
  const toggle = useCallback(() => {
    if (narrow) setDrawer((prev) => !prev);
    else setCollapsed((prev) => !prev);
  }, [narrow]);
  const previous = useCallback(() => go(-1), []);
  const next = useCallback(() => go(1), []);
  const home = useCallback(() => {
    if (page) navigateTo("/");
    else if (narrow && sidebar) actions.openSidebar();
    else actions.select(null);
  }, [page, narrow, sidebar, actions]);
  useEffect(() => {
    if (!narrow || !sidebar) setDrawer(false);
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (event.code === "KeyB" && sidebar && !page) {
        event.preventDefault();
        toggle();
      }
      if (event.code === "KeyN") {
        event.preventDefault();
        navigateTo("/");
        actions.select(null);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [narrow, sidebar, page, toggle, actions]);
  return (
    <NavigationProvider value={value}>
      <TooltipProvider delay={350}>
        <Toaster close={t("close")} notifications={t("notifications")} />
        <div
          className="workbench"
          data-sidebar={(page ? !!settings : visible) && !narrow}
        >
          <header className="workspace-titlebar" data-tauri-drag-region="">
            <fieldset
              aria-label={t("navigationHistory")}
              className="workspace-navigation"
              data-tauri-drag-region=""
            >
              {page && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigateBack(back)}
                  aria-label={t("back")}
                  className="min-h-11 gap-1 px-2 text-(length:--text-ui) text-muted-foreground md:min-h-9"
                >
                  <ArrowLeft aria-hidden="true" />
                  <span>{t("back")}</span>
                </Button>
              )}
              {!page && !narrow && (
                <>
                  <ActivityButton
                    compact
                    label={t("back")}
                    onClick={previous}
                    disabled={history.cursor === 0}
                    icon={ArrowLeft}
                  />
                  <ActivityButton
                    compact
                    label={t("forward")}
                    onClick={next}
                    disabled={history.cursor === history.items.length - 1}
                    icon={ArrowRight}
                  />
                </>
              )}
              {!page && sidebar && (
                <ActivityButton
                  compact
                  label={t(visible ? "hide" : "open")}
                  onClick={toggle}
                  icon={PanelLeft}
                />
              )}
            </fieldset>
            <div
              className="workspace-caption flex min-w-0 flex-1 items-center gap-1 self-stretch px-1 md:px-4"
              data-tauri-drag-region=""
            >
              <Slot
                name={page ? `title.${page}` : "editor.toolbar"}
                builtin={standalone}
              />
              {!page && <ChatTools compact={small} />}
            </div>
          </header>
          <div className="workspace-body">
            <nav aria-label={t("navigation")} className="workspace-rail">
              <ActivityButton
                icon={House}
                active={!page}
                label={t(page || (narrow && sidebar) ? "chats" : "new")}
                onClick={home}
              />
              <Slot name="activityBar" />
              <span className="hidden flex-1 md:block" />
              <Slot name="activityBar.footer" />
            </nav>
            <div className="workspace-panels">
              {narrow ? (
                <Sheet open={drawer && sidebar} onOpenChange={setDrawer}>
                  <SheetContent
                    side="left"
                    showCloseButton={false}
                    className="gap-0 bg-sidebar pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] data-[side=left]:w-[min(90%,22rem)]"
                  >
                    <div className="flex items-center justify-between border-b px-3 py-1">
                      <SheetTitle>{t("chats")}</SheetTitle>
                      <SheetClose
                        aria-label={t("close")}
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
                      {t("history")}
                    </SheetDescription>
                    <Slot name="primarySidebar" />
                  </SheetContent>
                </Sheet>
              ) : (
                sidebar && (
                  <aside
                    aria-label={t("chats")}
                    className="workspace-sidebar"
                    hidden={!!page || !visible}
                  >
                    <Slot name="primarySidebar" />
                    {!page && visible && (
                      <SidebarResize rightPanel={!!rightPanel} />
                    )}
                  </aside>
                )
              )}
              <main
                className={
                  page
                    ? "hidden"
                    : rightPanel
                      ? "relative hidden min-h-0 min-w-0 flex-1 flex-col md:flex"
                      : "relative flex min-h-0 min-w-0 flex-1 flex-col"
                }
              >
                <FooterHost>
                  <div className="workspace-editor flex min-h-0 min-w-0 flex-1 flex-col">
                    <Slot name="editor.content" />
                    <div className="max-h-[42%] shrink-0 overflow-auto empty:hidden">
                      <Slot name="extensions" />
                    </div>
                  </div>
                  <PluginSlot name="bottom" />
                </FooterHost>
              </main>
              {retained && (
                <div
                  ref={panel}
                  data-right-panel=""
                  className={!page && rightPanel ? "contents" : "hidden"}
                >
                  <PluginSlot name="right" builtin={retained} />
                </div>
              )}
              {page && !standalone && <Slot name={`page.${page}`} />}
              {pages.map((id) => (
                <BuiltinPage key={id} id={id} active={standalone === id} />
              ))}
            </div>
          </div>
          <Slot name="overlay" />
        </div>
      </TooltipProvider>
    </NavigationProvider>
  );
}

export default { id: "workbench", Component: Workbench } satisfies Plugin;
