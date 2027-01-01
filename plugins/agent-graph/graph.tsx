import {
  active,
  type ControlActions,
  Notice,
  namedChats,
  useOverview,
  useTarget,
} from "@inf.codes/plugin-inf-control/overview";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Clock,
  GitFork,
  History,
  Monitor,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  type PageProps,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GraphDiagram } from "./graph-diagram";
import { chains } from "./model";

export const pages = "workbench.pages/v1";
export type OpenChat = (id: string) => void;

export function GraphLink({
  page,
  taskId,
  close,
}: ControlActions & { page: string }) {
  const { t: tr } = useI18n("ui");
  const screens = useArea(pages);
  return (
    <Button
      variant={taskId ? "ghost" : "outline"}
      className="min-h-10 w-fit gap-2"
      size="sm"
      onClick={() => {
        close?.();
        screens.open(page, taskId ? { taskId } : {});
      }}
    >
      <GitFork aria-hidden="true" />
      {tr("Agent Graph")}
    </Button>
  );
}

function Canvas({ entry, openChat }: { entry?: string; openChat: OpenChat }) {
  const { t: tr, locale } = useI18n("ui");
  const { state } = useCore();
  const { device, deviceId, online } = useTarget();
  const screens = useArea(pages);
  const session = useOverview(true);
  const { data } = session;
  const chats = useMemo(() => namedChats(state?.chats ?? []), [state?.chats]);
  const all = useMemo(() => chains(data?.deliveries ?? []), [data]);
  const [picked, choose] = useState<string>();
  const [workerPage, go] = useState<number>();
  const selected =
    all.find((c) => c.id === picked) ??
    all.find((c) => c.messages.some((row) => row.taskId === entry)) ??
    all[0];
  const worker = selected?.messages.find((row) => row.taskId === entry)?.worker;
  const index = selected?.edges.findIndex((row) => row.worker === worker) ?? -1;
  const pageCount = Math.ceil((selected?.edges.length ?? 0) / 8);
  const page = Math.max(
    0,
    Math.min(pageCount - 1, workerPage ?? Math.floor(index / 8)),
  );
  const graph = useRef<HTMLDivElement>(null);
  const picker = useId();
  useLayoutEffect(() => {
    if (!graph.current) return;
    graph.current.scrollTop = 0;
    graph.current
      .querySelector(".graph-node[data-current]")
      ?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [selected?.id, page]);
  const formatter = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <main className="graph-page" aria-label={tr("Agent Graph")}>
      <div className="graph-toolbar">
        <div className="mx-auto grid w-full max-w-4xl items-end gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-5 sm:px-7 sm:py-5">
          <div className="grid min-w-0 gap-1.5">
            <span className="text-xs text-muted-foreground">
              {tr("Computer")}
            </span>
            <Button
              className="h-10 w-full min-w-0 justify-start"
              variant="outline"
              aria-label={tr("Choose computer")}
              title={deviceId}
              onClick={() =>
                window.dispatchEvent(new CustomEvent("inf:devices"))
              }
            >
              <Monitor aria-hidden="true" />
              <span className="min-w-0 truncate">{device}</span>
              <ChevronDown className="ml-auto" aria-hidden="true" />
            </Button>
          </div>
          {selected && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={picker} className="text-xs text-muted-foreground">
                {tr("Chain")}
              </Label>
              <SelectField
                id={picker}
                value={selected.id}
                className="h-10 w-full min-w-0"
                virtualized
                items={all.map((chain) => {
                  const first = chain.messages[0];
                  const when = first.createdAt
                    ? `${formatter.format(first.createdAt)} · #${first.seq}`
                    : `#${first.seq}`;
                  return {
                    value: chain.id,
                    label: `${when} · ${chats.get(chain.owner)?.label ?? "Chat unavailable"}`,
                    icon: chain.messages.some((row) => active(row.status)) ? (
                      <Clock aria-label={tr("In progress")} />
                    ) : (
                      <History aria-hidden="true" />
                    ),
                  };
                })}
                onValueChange={(id) => {
                  choose(id);
                  go(0);
                }}
              />
            </div>
          )}
        </div>
      </div>
      {selected ? (
        <>
          <div className="graph-canvas" ref={graph}>
            <GraphDiagram
              key={selected.id}
              chain={selected}
              chats={chats}
              focus={worker}
              edges={selected.edges.slice(page * 8, (page + 1) * 8)}
              openChat={openChat}
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-3 text-center text-xs text-muted-foreground">
            {pageCount > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  size="icon"
                  variant="outline"
                  className="size-10"
                  aria-label={tr("Previous workers")}
                  disabled={!page}
                  onClick={() => go(page - 1)}
                >
                  <ArrowLeft />
                </Button>
                {page + 1} {tr("of")} {pageCount}
                <Button
                  size="icon"
                  variant="outline"
                  className="size-10"
                  aria-label={tr("More workers")}
                  disabled={page + 1 === pageCount}
                  onClick={() => go(page + 1)}
                >
                  <ArrowRight />
                </Button>
              </div>
            )}
            <p>
              {selected.closed && tr("Chain closed.") + " "}
              {tr("Select a chat or arrow to see messages")}
            </p>
          </div>
        </>
      ) : (
        <div className="m-auto flex w-full max-w-sm flex-col items-center gap-3 p-6 text-center text-sm wrap-anywhere">
          <GitFork
            className="size-8 text-muted-foreground"
            aria-hidden="true"
          />
          {!online ? (
            <p role="status">
              {tr("Inf Control is unavailable on this computer.")}
            </p>
          ) : session.loadError ? (
            <Notice session={session} />
          ) : !data ? (
            <p role="status">{tr("Loading graph…")}</p>
          ) : (
            <>
              <h2 className="text-base font-semibold">
                {tr("No chat tasks yet")}
              </h2>
              <p className="leading-relaxed text-muted-foreground">
                {tr(
                  "Ask an agent to delegate work to another chat on this computer. Assignments and replies will appear here.",
                )}
              </p>
            </>
          )}
          <Button
            className="mt-1 min-h-10"
            variant="outline"
            onClick={screens.clear}
          >
            <ArrowLeft aria-hidden="true" />
            {tr("Back to chats")}
          </Button>
        </div>
      )}
    </main>
  );
}

export function GraphPage({
  active,
  params,
  openChat,
}: PageProps & { openChat: OpenChat }) {
  const { t: tr } = useI18n("ui");
  const screens = useArea(pages);
  const { node } = useTarget();
  useEffect(() => {
    if (!active) return;
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !document.querySelector(
          '[role="dialog"], [role="listbox"], [role="menu"]',
        )
      ) {
        event.preventDefault();
        screens.back();
      }
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [active, screens]);
  if (!active) return null;
  const entry = typeof params.taskId === "string" ? params.taskId : undefined;
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 gap-1 px-2 text-muted-foreground md:h-7"
            aria-label={tr("Close Agent Graph")}
            onClick={screens.back}
          >
            <ArrowLeft /> {tr("Back")}
          </Button>
        </div>
        <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <GitFork aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{tr("Agent Graph")}</span>
        </h1>
      </header>
      <div className="workspace-panels bg-canvas">
        <Canvas
          key={JSON.stringify([node, entry])}
          entry={entry}
          openChat={openChat}
        />
      </div>
    </>
  );
}
