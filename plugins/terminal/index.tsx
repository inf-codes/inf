import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  ChevronDown,
  ChevronUp,
  Expand,
  LoaderCircle,
  Plus,
  RotateCw,
  Shrink,
  SquareTerminal,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { toast } from "@inf.codes/ui/components/toast";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useComputers } from "../devices/display";
import { inDeviceGroup } from "../devices/group";
import { useNodeProjects } from "../projects/use-folders";
import { useFooterTarget } from "../workbench/footer";
import { list, metadata, type Session, session } from "./model";
import { Screen } from "./screen";
import { Computer, Create, type Machine, Tabs } from "./toolbar";

type Prompt = { kind: "close" | "rename"; tab: Session };
type Controls = {
  nodes: Machine[];
  current: Machine;
  choose: (node: string) => void;
  expanded: boolean;
  toggle: (next: boolean) => void;
  selected?: string;
  select: (id?: string) => void;
};

function Panel({
  state,
  dispatch,
  nodes,
  current,
  choose,
  expanded,
  toggle,
  selected,
  select,
}: PluginContext & Controls) {
  const { t } = useTranslation("terminal");
  const { node, online } = current;
  const computer = useComputers();
  const meta = metadata(state.nodes[node]?.snapshot?.plugins.terminal);
  const [items, setItems] = useState<Session[]>();
  const [failed, setFailed] = useState(false);
  const [request, reload] = useState(0);
  const [pending, setPending] = useState(false);
  const [prompt, setPrompt] = useState<Prompt>();
  const [maximized, maximize] = useState(false);
  const [height, setHeight] = useState(286);
  const [hidden, setHidden] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const home = useRoute() === "/";
  const footer = useFooterTarget();
  const launch = useRef<HTMLButtonElement>(null);
  const collapse = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(expanded);
  useLayoutEffect(() => {
    if (wasOpen.current !== expanded) {
      const target = expanded ? collapse.current : launch.current;
      target?.focus({ preventScroll: true });
    }
    wasOpen.current = expanded;
  }, [expanded]);
  const active = items?.find((item) => item.id === selected);
  const visible = expanded && home && online && !hidden;
  const folders = useNodeProjects(state, node);
  const count = meta?.count ?? 0;
  const revision = meta?.revision;
  const applyList = useEffectEvent((rows: Session[]) => {
    setItems(rows);
    // Pin the first tab once. If someone closes it from another device, do
    // not redirect the next keystroke to whichever process now sorts first.
    if (!selected && !pending && rows[0]) select(rows[0].id);
  });

  useEffect(() => {
    const changed = () => setHidden(document.hidden);
    changed();
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    void list(dispatch, node, signal).then(
      (rows) => {
        if (!signal.aborted) applyList(rows);
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [dispatch, node, visible, revision, request]);

  async function mutate(
    action: "open" | "rename" | "close",
    payload: { id: string; title?: string } | { projectId?: string },
  ) {
    if (!online || pending) return;
    if (action === "open") toggle(true);
    setPending(true);
    try {
      const result = await dispatch(node, {
        plugin: "terminal",
        action,
        payload,
      });
      if (action === "open") {
        const created = session(result);
        setItems((rows) =>
          rows?.some((row) => row.id === created.id)
            ? rows
            : [...(rows ?? []), created],
        );
        select(created.id);
      } else if (action === "close" && "id" in payload) {
        setItems((rows) => rows?.filter((row) => row.id !== payload.id));
        if (active && payload.id === active.id) {
          const index = items?.indexOf(active) ?? 0;
          select(items?.[index + 1]?.id ?? items?.[index - 1]?.id);
        }
      }
    } catch (reason) {
      toast.add({
        type: "error",
        title: t(
          reason === "outcome_unknown"
            ? "uncertain"
            : action === "open"
              ? "openError"
              : "failed",
        ),
      });
    } finally {
      setPrompt(undefined);
      setPending(false);
      reload((n) => n + 1);
    }
  }

  function create(projectId?: string) {
    void mutate("open", projectId ? { projectId } : {});
  }
  function fold() {
    if (expanded) {
      maximize(false);
      toggle(false);
    } else if (online && count === 0) create();
    else toggle(true);
  }

  const key = useEffectEvent((event: KeyboardEvent) => {
    if (
      !home ||
      event.code !== "Backquote" ||
      !event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.repeat ||
      event.isComposing ||
      document.querySelector('[role="dialog"]')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) create();
    else fold();
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => key(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  function resize(value: number) {
    const max = (panel.current?.parentElement?.clientHeight ?? 600) * 0.72;
    setHeight(Math.min(max, Math.max(140, Math.round(value))));
  }

  if (footer && !expanded) {
    const target = [
      computer(node).label,
      !online && t("offline"),
      count > 0 && t("switch", { total: count }),
      active?.title,
    ]
      .filter(Boolean)
      .join(" · ");
    return createPortal(
      <Button
        ref={launch}
        type="button"
        variant="ghost"
        size="icon"
        className="relative size-9 text-muted-foreground pointer-coarse:size-11 max-md:size-11"
        data-terminal=""
        data-open="false"
        aria-label={t("show")}
        aria-description={target}
        title={`${t("show")} · ${target}`}
        aria-expanded={false}
        onClick={() => toggle(true)}
      >
        <SquareTerminal className="size-4" aria-hidden="true" />
        {count > 0 && (
          <span
            aria-hidden="true"
            className="absolute top-[calc(50%-10px)] right-[calc(50%-11px)] size-[6px] rounded-full bg-highlight"
          />
        )}
      </Button>,
      footer,
    );
  }
  return (
    <section
      ref={panel}
      data-terminal=""
      aria-label={t("title")}
      className="terminal-panel"
      data-open={expanded}
      data-maximized={expanded && maximized}
      style={expanded && !maximized ? { height } : undefined}
    >
      {expanded && !maximized && (
        <input
          type="range"
          min={140}
          max={Math.max(
            height,
            (panel.current?.parentElement?.clientHeight ?? 600) * 0.72,
          )}
          value={height}
          className="terminal-grip"
          aria-label={t("resize")}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              resize(
                (panel.current?.clientHeight ?? height) +
                  (e.key === "ArrowUp" ? 16 : -16),
              );
            }
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId) && panel.current)
              resize(panel.current.getBoundingClientRect().bottom - e.clientY);
          }}
          onChange={(e) => resize(e.currentTarget.valueAsNumber)}
        />
      )}
      <div className="terminal-toolbar">
        {!expanded && (
          <Button
            type="button"
            ref={launch}
            className="terminal-launch"
            size="sm"
            variant="ghost"
            aria-label={t("show")}
            aria-expanded={false}
            onClick={fold}
          >
            <SquareTerminal aria-hidden="true" />
            <span>{t("title")}</span>
            {count > 0 && <span className="terminal-count">{count}</span>}
            <ChevronUp className="size-3" />
          </Button>
        )}
        <Computer nodes={nodes} current={current} select={choose} />
        {expanded &&
          (online && items?.length ? (
            <Tabs
              items={items}
              active={active}
              select={select}
              rename={(tab) => setPrompt({ kind: "rename", tab })}
              close={(tab) => {
                if (tab.exitCode !== null) void mutate("close", { id: tab.id });
                else setPrompt({ kind: "close", tab });
              }}
            />
          ) : (
            <span className="flex-1" />
          ))}
        <Create
          node={node}
          disabled={!online || pending}
          open={create}
          folders={folders}
        />
        {expanded && (
          <>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="terminal-icon"
              aria-label={t(maximized ? "restore" : "maximize")}
              title={t(maximized ? "restore" : "maximize")}
              onClick={() => maximize(!maximized)}
            >
              {maximized ? <Shrink /> : <Expand />}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="terminal-icon"
              ref={collapse}
              title={t("hide")}
              aria-label={t("hide")}
              aria-expanded={true}
              onClick={fold}
            >
              <ChevronDown />
            </Button>
          </>
        )}
      </div>
      {expanded &&
        (!online ? (
          <div className="terminal-empty">
            {t("disconnected", { node: computer(node).label })}
          </div>
        ) : failed && !active ? (
          <div className="terminal-empty">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => reload((n) => n + 1)}
            >
              <RotateCw />
              {t("retry")}
            </Button>
          </div>
        ) : !items || (!active && pending) ? (
          <div className="terminal-empty">
            <LoaderCircle
              className="size-4 animate-spin"
              aria-label={t("loading")}
            />
          </div>
        ) : !active ? (
          <div className="terminal-empty">
            {selected && t("closed")}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => create()}
              disabled={pending}
            >
              <Plus />
              {t("new")}
            </Button>
          </div>
        ) : (
          visible && (
            <>
              <Screen
                key={active.id}
                id={active.id}
                node={node}
                dispatch={dispatch}
                exited={active.exitCode !== null}
              />
              {active.exitCode !== null && (
                <div
                  role="status"
                  className="px-3 py-1 text-xs text-muted-foreground"
                >
                  {t("exited", { code: active.exitCode })}
                </div>
              )}
            </>
          )
        ))}
      {prompt && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setPrompt(undefined);
          }}
        >
          <DialogContent
            showCloseButton={false}
            initialFocus={prompt.kind === "rename" ? titleField : undefined}
          >
            <DialogHeader>
              <DialogTitle>
                {t(prompt.kind === "rename" ? "rename" : "confirm")}
              </DialogTitle>
              <DialogDescription>
                {t(prompt.kind === "rename" ? "shared" : "consequence", {
                  title: prompt.tab.title,
                  node,
                })}
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (prompt.kind === "rename") {
                  const title = titleField.current?.value.trim();
                  if (title)
                    void mutate("rename", { id: prompt.tab.id, title });
                } else void mutate("close", { id: prompt.tab.id });
              }}
            >
              {prompt.kind === "rename" && (
                <Input
                  aria-label={t("name")}
                  className="mb-4"
                  ref={titleField}
                  defaultValue={prompt.tab.title}
                  required
                  maxLength={80}
                  pattern=".*\S.*"
                />
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => setPrompt(undefined)}
                >
                  {t("cancel")}
                </Button>
                <Button type="submit" disabled={!online || pending}>
                  {t(prompt.kind === "rename" ? "save" : "close")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function Terminal(context: PluginContext) {
  const { state, dispatch } = context;
  // The screen drains accepted input when folded. A retired group must
  // never drain that queue through a bridge now serving another group.
  const live = useRef(true);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const send = useCallback<PluginContext["dispatch"]>(
    (node, action) =>
      live.current ? dispatch(node, action) : Promise.reject("offline"),
    [dispatch],
  );
  const [target, setTarget] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<
    Record<string, string | undefined>
  >({});
  const nodes = Object.entries(state.nodes).flatMap(([node, peer]) => {
    const available = !!metadata(peer.snapshot?.plugins.terminal);
    return available || node === target
      ? [{ node, online: available && peer.online }]
      : [];
  });
  if (target && !nodes.some((item) => item.node === target))
    nodes.push({ node: target, online: false });
  const current =
    nodes.find(({ node }) => node === (target ?? state.local)) ??
    nodes.find((item) => item.online) ??
    nodes[0];
  if (!current) return null;
  const { node } = current;
  return (
    <Panel
      {...context}
      dispatch={send}
      key={node}
      current={current}
      choose={setTarget}
      nodes={nodes}
      expanded={expanded}
      toggle={(open) => {
        setTarget(node);
        setExpanded(open);
      }}
      selected={selection[node]}
      select={(id) => setSelection((prev) => ({ ...prev, [node]: id }))}
    />
  );
}

export default {
  id: "terminal",
  optional: true,
  slot: "workbench.bottom",
  Component: inDeviceGroup(Terminal),
} satisfies Plugin;
