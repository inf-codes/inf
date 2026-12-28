import { useTranslation } from "@inf.codes/i18n";
import {
  navigateTo,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  GitFork,
  History,
  WifiOff,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useComputers } from "../devices/display";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { GraphDiagram } from "./graph-diagram";
import {
  type Chain,
  type GraphChat,
  graphChats,
  initialComputer,
  type Overview,
  overview,
} from "./graph-model";
import { useGraphNavigation, useGraphRead } from "./graph-session";
import { type Owner, owner, plugin } from "./model";
import { useChannel, useOwner } from "./session";
import "./graph.css";

export function GraphLauncher() {
  const { t } = useTranslation(plugin);
  const { active, open } = useGraphNavigation();
  return (
    <span className="graph-launcher contents">
      <ActivityButton
        icon={GitFork}
        label={t("graph.title")}
        active={active}
        onClick={() => open()}
      />
    </span>
  );
}

export function GraphTitle() {
  const { t } = useTranslation(plugin);
  return (
    <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
      <GitFork aria-hidden="true" className="size-4 shrink-0" />
      <span className="truncate">{t("graph.title")}</span>
    </h1>
  );
}

export function GraphLink({
  target,
  taskId,
  close,
}: {
  target?: Owner;
  taskId?: string;
  close?: () => void;
}) {
  const { open } = useGraphNavigation();
  const { t } = useTranslation(plugin);
  if (target && !target.supportsGraph) return null;
  return (
    <Button
      variant={target ? "ghost" : "outline"}
      className="min-h-10 w-fit gap-2"
      size="sm"
      onClick={() => {
        close?.();
        open(
          target && taskId
            ? { key: target.key, nodeId: target.nodeId, taskId }
            : undefined,
        );
      }}
    >
      <GitFork aria-hidden="true" />
      {t("graph.title")}
    </Button>
  );
}

function Center({ children }: { children: ReactNode }) {
  return (
    <div className="m-auto flex w-full max-w-sm flex-col items-center gap-3 p-6 text-center text-sm [overflow-wrap:anywhere]">
      {children}
    </div>
  );
}

function Toolbar({ children }: { children: ReactNode }) {
  return (
    <div className="graph-toolbar">
      <div className="mx-auto grid w-full max-w-4xl items-end gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-5 sm:px-7 sm:py-5">
        {children}
      </div>
    </div>
  );
}

function ChainPicker({
  value,
  chats,
  page,
  choose,
}: {
  value: Overview;
  chats: Map<string, GraphChat>;
  page: number;
  choose: (page: number, taskId?: string) => void;
}) {
  const { t, i18n } = useTranslation(plugin);
  const id = useId();
  const selected = value.selected?.chain;
  const rows =
    selected && !value.items.some((row) => row.taskId === selected.taskId)
      ? [selected, ...value.items]
      : value.items;
  const format = new Intl.DateTimeFormat(i18n.language, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  function label(chain: Chain) {
    const title = chats.get(chain.owner)?.label ?? t("graph.missing");
    const order =
      chain.occurrence > 1
        ? ` · ${t("graph.sequence", { index: chain.occurrence })}`
        : "";
    return `${format.format(chain.began)}${order} · ${title}`;
  }
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {t("graph.chain")}
      </Label>
      <SelectField
        id={id}
        value={selected?.taskId ?? null}
        className="h-10 w-full"
        placeholder={t("graph.history")}
        items={[
          ...(page ? [{ value: "newer", label: t("graph.later") }] : []),
          ...rows.map((row) => ({
            value: row.taskId,
            label: label(row),
            icon: row.active ? (
              <Clock aria-label={t("graph.active")} />
            ) : (
              <History aria-hidden="true" />
            ),
          })),
          ...(value.more
            ? [{ value: "older", label: t("graph.earlier") }]
            : []),
        ]}
        onValueChange={(next) => {
          if (next === "older") choose(page + 1);
          else if (next === "newer") choose(page - 1);
          else choose(page, next);
        }}
      />
    </div>
  );
}

type Location = { chainPage: number; taskId?: string; workerPage?: number };

function WorkerPages({
  page,
  pages,
  pending,
  go,
}: {
  page: number;
  pages: number;
  pending: boolean;
  go: (page: number) => void;
}) {
  const { t } = useTranslation(plugin);
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const first = page === 0;
  const last = page + 1 === pages;
  // At the end of the range the reverse direction is the next useful action.
  useLayoutEffect(() => {
    if (first && document.activeElement === previous.current)
      next.current?.focus({ preventScroll: true });
    if (last && document.activeElement === next.current)
      previous.current?.focus({ preventScroll: true });
  }, [first, last]);
  return (
    <div className="flex items-center gap-2">
      <Button
        ref={previous}
        size="icon"
        variant="outline"
        className="size-10 aria-disabled:opacity-50"
        tabIndex={first ? -1 : 0}
        aria-disabled={pending || first}
        aria-label={t("graph.previousWorkers")}
        onClick={() => {
          if (!pending && !first) go(page - 1);
        }}
      >
        <ArrowLeft aria-hidden="true" />
      </Button>
      <span role="status" aria-busy={pending}>
        {t("graph.page", { page: page + 1, pages })}
      </span>
      <Button
        ref={next}
        size="icon"
        variant="outline"
        className="size-10 aria-disabled:opacity-50"
        tabIndex={last ? -1 : 0}
        aria-disabled={pending || last}
        aria-label={t("graph.nextWorkers")}
        onClick={() => {
          if (!pending && !last) go(page + 1);
        }}
      >
        <ArrowRight aria-hidden="true" />
      </Button>
    </div>
  );
}

function Computer({
  context,
  target,
  entry,
  device,
  current,
}: {
  context: PluginContext;
  target: Owner;
  entry?: string;
  device: ReactNode;
  current?: string;
}) {
  const { t } = useTranslation(plugin);
  const channel = useChannel(context, target);
  const raw = context.state.nodes[target.nodeId]?.snapshot?.plugins.chats;
  const chats = useMemo(() => graphChats(raw), [raw]);
  const [location, locate] = useState<Location>({
    chainPage: 0,
    taskId: entry,
  });
  const { value, previous, failed, retry } = useGraphRead<
    Overview & { chainPage: number }
  >(
    channel,
    target,
    location,
    (previous) => ({
      kind: "overview",
      current: current ?? null,
      chainPage: location.chainPage,
      taskId: location.taskId ?? previous?.selected?.chain.taskId ?? null,
      workerPage: location.workerPage ?? previous?.selected?.page ?? null,
    }),
    (data) => ({ ...overview(data), chainPage: location.chainPage }),
  );
  // Keep the keyboard focus on the same picker while the next page loads.
  const menu = value ?? previous;
  const paging =
    !value &&
    location.workerPage !== undefined &&
    previous?.chainPage === location.chainPage &&
    previous.selected?.chain.taskId === location.taskId;
  const selected = value?.selected ?? (paging ? previous.selected : undefined);
  const graph = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!graph.current) return;
    graph.current.scrollTop = 0;
    graph.current.querySelector(".graph-node[data-current]")?.scrollIntoView({
      block: "nearest",
      behavior: "instant",
    });
  }, [selected?.chain.taskId, selected?.page]);
  return (
    <>
      <Toolbar>
        {device}
        {menu && (menu.selected || menu.chainPage > 0) && (
          <ChainPicker
            value={menu}
            chats={chats}
            page={menu.chainPage}
            choose={(chainPage, taskId) => locate({ chainPage, taskId })}
          />
        )}
      </Toolbar>
      {failed ? (
        <Center>
          <p role="alert">{t("graph.failed")}</p>
          <Button
            variant="outline"
            className="min-h-10"
            onClick={() => {
              locate({ chainPage: 0 });
              retry();
            }}
          >
            {t("graph.retry")}
          </Button>
        </Center>
      ) : selected ? (
        <>
          <div
            className="graph-canvas"
            ref={graph}
            aria-busy={paging}
            inert={paging}
          >
            <GraphDiagram
              key={selected.chain.taskId}
              target={target}
              channel={channel}
              chats={chats}
              diagram={selected}
              highlight={location.taskId === entry && !!entry}
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-3 text-center text-xs text-muted-foreground">
            {selected.pages > 1 && (
              <WorkerPages
                page={selected.page}
                pages={selected.pages}
                pending={paging}
                go={(workerPage) =>
                  locate({
                    ...location,
                    taskId: selected.chain.taskId,
                    workerPage,
                  })
                }
              />
            )}
            <p>
              {selected.chain.closed && `${t("closed")}. `}
              {t("graph.show")}
            </p>
          </div>
        </>
      ) : !value && target.revision ? (
        <Center>
          <p role="status">{t("graph.loading")}</p>
        </Center>
      ) : (
        <Center>
          <GitFork
            className="size-8 text-muted-foreground"
            aria-hidden="true"
          />
          <h2 className="text-base font-semibold">{t("graph.empty")}</h2>
          <p className="leading-relaxed text-muted-foreground">
            {t("graph.start")}
          </p>
          <Button
            className="mt-1 min-h-10"
            variant="outline"
            onClick={() => navigateTo("/")}
          >
            <ArrowLeft aria-hidden="true" />
            {t("graph.back")}
          </Button>
        </Center>
      )}
    </>
  );
}

export function GraphPage(context: PluginContext) {
  const { active, entry } = useGraphNavigation();
  const { selected, composerNode } = useWorkbench();
  const list = context.state.plugins.get(plugin) ?? [];
  const nodes = list.flatMap(
    ({ nodeId }) => owner(context.state, nodeId) ?? [],
  );
  return (
    <GraphView
      key={entry?.visit ?? 0}
      context={context}
      visible={active}
      nodes={nodes}
      preferred={selected?.nodeId ?? composerNode ?? context.state.local}
      current={selected}
      link={entry?.link}
    />
  );
}

function GraphView({
  context,
  visible,
  nodes,
  preferred,
  current,
  link,
}: {
  context: PluginContext;
  visible: boolean;
  nodes: Owner[];
  preferred?: string | null;
  current: { nodeId: string; id: string } | null;
  link?: { key: string; nodeId: string; taskId: string };
}) {
  const { t } = useTranslation(plugin);
  const computers = useComputers();
  const source = useNetworkSource();
  const [selected, choose] = useState(() => {
    if (link) return link.nodeId;
    // Inf Control's filtered binding skips provider-only updates. Read the
    // latest local headers once on entry without subscribing to token deltas.
    const state = source?.getSnapshot() ?? context.state;
    return initialComputer(
      nodes,
      preferred,
      (id) => state.nodes[id]?.snapshot?.plugins.providers,
    );
  });
  const node =
    selected ??
    nodes.find((row) => row.online)?.nodeId ??
    nodes[0]?.nodeId ??
    "";
  const target = useOwner(context, node);
  const id = useId();
  const main = useRef<HTMLElement>(null);
  const focusDevice = useRef(false);
  useLayoutEffect(() => {
    if (!focusDevice.current) return;
    focusDevice.current = false;
    document.getElementById(id)?.focus({ preventScroll: true });
  }, [node, id]);
  useLayoutEffect(() => {
    if (visible) main.current?.focus({ preventScroll: true });
  }, [visible]);
  const device = (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {t("computer")}
      </Label>
      <SelectField
        id={id}
        className="h-10 w-full"
        value={node}
        disabled={!nodes.length}
        items={nodes.map(({ nodeId, online }) => {
          const display = computers(nodeId);
          return {
            value: nodeId,
            label: display.label + (online ? "" : ` · ${t("offline")}`),
            icon: <display.Icon aria-hidden="true" />,
          };
        })}
        onValueChange={(next) => {
          focusDevice.current = next !== node;
          choose(next);
        }}
      />
    </div>
  );
  return (
    <main
      className="graph-page"
      ref={main}
      tabIndex={-1}
      aria-label={t("graph.title")}
    >
      {target?.online && target.supportsGraph ? (
        <Computer
          key={target.key}
          context={context}
          target={target}
          device={device}
          entry={link?.key === target.key ? link.taskId : undefined}
          current={current?.nodeId === node ? current.id : undefined}
        />
      ) : (
        <>
          <Toolbar>{device}</Toolbar>
          <Center>
            {!target?.online && (
              <WifiOff
                aria-hidden="true"
                className="size-7 text-muted-foreground"
              />
            )}
            <p role="status">
              {t(
                target?.online
                  ? "graph.update"
                  : target
                    ? "graph.offline"
                    : "unavailable",
              )}
            </p>
            <Button
              className="min-h-10"
              variant="outline"
              onClick={() => navigateTo("/")}
            >
              <ArrowLeft aria-hidden="true" />
              {t("graph.back")}
            </Button>
          </Center>
        </>
      )}
    </main>
  );
}
