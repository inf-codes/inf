import { useTranslation } from "@inf.codes/i18n";
import {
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
  useEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
} from "react";
import { ActivityButton } from "./activity";
import {
  initialHistory,
  type Navigation,
  NavigationContext,
  navigate,
} from "./context";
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
  const back = pluginDetail ? "/plugins" : "/";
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
        navigateTo(back);
      }
    };
    window.addEventListener("keydown", leavePage);
    return () => window.removeEventListener("keydown", leavePage);
  }, [page, back]);
  const [rightPanel, showPanel] = useState<string>();
  // Keep the last panel mounted so a live document survives collapse.
  const [lastPanel, retain] = useState<string>();
  useEffect(() => {
    if (rightPanel) retain(rightPanel);
  }, [rightPanel]);
  const narrow = useSyncExternalStore(
    subscribeViewport,
    () => (rightPanel && !page ? compact : mobile)?.matches ?? false,
    () => false,
  );
  useEffect(() => {
    if (rightPanel && state.catalog.get(rightPanel)?.status !== "enabled")
      showPanel(undefined);
  }, [rightPanel, state.catalog]);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const sidebar = state.catalog.get("chat-list")?.status === "enabled";
  const visible = sidebar && (narrow ? drawer : !collapsed);
  const small = useSyncExternalStore(
    subscribeViewport,
    () => mobile?.matches ?? false,
    () => false,
  );
  const chatVisible = !page && !(narrow && visible) && !(rightPanel && small);
  const value = useMemo<Navigation>(
    () => ({
      rightPanel: page ? undefined : rightPanel,
      showPanel,
      selected: history.items[history.cursor],
      chatVisible,
      destination,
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
    [history, destination, rightPanel, page, chatVisible],
  );
  function toggle() {
    if (narrow) setDrawer((prev) => !prev);
    else setCollapsed((prev) => !prev);
  }
  useEffect(() => {
    if (!narrow || !sidebar) setDrawer(false);
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (event.code === "KeyB" && sidebar && !page) {
        event.preventDefault();
        if (narrow) setDrawer((prev) => !prev);
        else setCollapsed((prev) => !prev);
      }
      if (event.code === "KeyN") {
        event.preventDefault();
        if (mobile?.matches) showPanel(undefined);
        navigateTo("/");
        go(null);
        setDrawer(false);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [narrow, sidebar, page]);
  return (
    <NavigationContext value={value}>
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
                  onClick={() => navigateTo(back)}
                  className="h-9 gap-1 px-2 text-(length:--text-ui) text-muted-foreground md:h-7"
                >
                  <ArrowLeft aria-hidden="true" />
                  {t("back")}
                </Button>
              )}
              {!page && !narrow && (
                <>
                  <ActivityButton
                    compact
                    label={t("back")}
                    onClick={() => go(-1)}
                    disabled={history.cursor === 0}
                    icon={ArrowLeft}
                  />
                  <ActivityButton
                    compact
                    label={t("forward")}
                    onClick={() => go(1)}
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
              className="flex min-w-0 flex-1 items-center gap-1 self-stretch px-1 md:px-3"
              data-tauri-drag-region=""
            >
              <Slot
                name={page ? `title.${page}` : "editor.toolbar"}
                builtin={standalone}
              />
              {!page && <PluginSlot name="tools" />}
            </div>
          </header>
          <div className="workspace-body">
            <nav aria-label={t("navigation")} className="workspace-rail">
              <ActivityButton
                icon={House}
                active={!page}
                label={t(page || (narrow && sidebar) ? "chats" : "new")}
                onClick={() =>
                  page
                    ? navigateTo("/")
                    : narrow && sidebar
                      ? value.openSidebar()
                      : value.select(null)
                }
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
                <div className="workspace-editor flex min-h-0 min-w-0 flex-1 flex-col">
                  <Slot name="editor.content" />
                  <div className="max-h-[42%] shrink-0 overflow-auto empty:hidden">
                    <Slot name="extensions" />
                  </div>
                </div>
                <PluginSlot name="bottom" />
              </main>
              {(rightPanel || lastPanel) && (
                <div
                  data-right-panel=""
                  className={!page && rightPanel ? "contents" : "hidden"}
                >
                  <PluginSlot name="right" builtin={rightPanel ?? lastPanel} />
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
    </NavigationContext>
  );
}

export default { id: "workbench", Component: Workbench } satisfies Plugin;
