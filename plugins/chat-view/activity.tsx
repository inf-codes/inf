import caret from "@iconify-icons/ph/caret-down";
import check from "@iconify-icons/ph/check-circle";
import fork from "@iconify-icons/ph/git-fork";
import globe from "@iconify-icons/ph/globe";
import stopped from "@iconify-icons/ph/minus-circle";
import spinner from "@iconify-icons/ph/spinner-gap";
import failed from "@iconify-icons/ph/warning-circle";
import { AgentActivity } from "@inf.codes/ui/agents/agent-activity";
import { type CitationItem, Citations } from "@inf.codes/ui/agents/citations";
import { FileDiff } from "@inf.codes/ui/agents/file-diff";
import { ImageGeneration } from "@inf.codes/ui/agents/image-generation";
import { ThinkingShimmer } from "@inf.codes/ui/agents/loading-states/thinking-shimmer";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { type TodoItem, TodoList } from "@inf.codes/ui/agents/todo-list";
import { ToolResult, ToolResultOutput } from "@inf.codes/ui/agents/tool-result";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronDown,
  LoaderCircle,
  SquareTerminal,
  WifiOff,
} from "@inf.codes/ui/components/icons";
import {
  type Activity,
  Icon,
  type Subagent,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useId, useState } from "react";
import {
  elapsed,
  interleave,
  live,
  mergeInvocations,
  phase,
} from "./activity-model";
import { Code } from "./code";
import { useDisclosure } from "./disclosure";
import { Markdown } from "./markdown";
import { patchContent, patches, patchFilename } from "./patches";
import { ReplyMarkdown } from "./reply";
import type { ReplyVisuals } from "./visuals";

type Props = { turn: Turn; item: Activity };
type GroupProps = { turn: Turn; items: Activity[] };

function Arrow({ open }: { open: boolean }) {
  return (
    <span
      className={
        "inline-flex shrink-0 motion-safe:transition-transform " +
        (open ? "rotate-180" : "")
      }
    >
      <Icon glyph={caret} size={14} />
    </span>
  );
}
function Mark({ status }: { status: ReturnType<typeof phase> }) {
  return (
    <span
      className={
        "inline-flex " +
        (status === "running"
          ? "motion-safe:animate-spin"
          : status === "error"
            ? "text-danger"
            : "")
      }
    >
      <Icon
        glyph={
          status === "running"
            ? spinner
            : status === "error"
              ? failed
              : status === "cancelled"
                ? stopped
                : check
        }
        size={14}
      />
    </span>
  );
}

function Result({ turn, item, standalone }: Props & { standalone?: boolean }) {
  const { t: tr } = useI18n("ui");
  const { error } = useCore();
  const disclosure = useDisclosure(
    turn,
    "tool",
    [JSON.stringify([item.agentId, item.id])],
    false,
    standalone ? "commands" : undefined,
  );
  const terminal = item.kind.toLowerCase() === "command";
  const command = terminal ? item.command || item.title : "";
  const status = phase(item.status, turn, item.exitCode);
  const failedConnection = status === "running" && !!error;
  const duration =
    item.startedAt && item.endedAt && item.endedAt - item.startedAt >= 1000
      ? elapsed(item.endedAt - item.startedAt)
      : null;
  let output = item.detail ?? "";
  if (command && output === command) output = "";
  else if (command && output.startsWith(command + "\n"))
    output = output.slice(command.length + 1);
  const exit = item.exitCode;
  const exitLabel = exit === undefined ? null : "Exit code " + exit;
  return (
    <div data-activity={item.id} data-tool-row="">
      <ToolResult
        {...disclosure}
        kind={terminal ? "terminal" : "custom"}
        status={failedConnection ? "cancelled" : status}
        title={terminal ? tr("Command") : item.title}
        tool={
          terminal
            ? command.split("\n", 1)[0]
            : item.tool && !item.title.includes(item.tool)
              ? item.tool
              : null
        }
        meta={
          duration ? (
            <span className="hidden sm:inline">{duration}</span>
          ) : undefined
        }
        defaultOpen={false}
        collapseOnComplete={false}
        copyText={output || command || item.title}
        labels={
          failedConnection
            ? { cancelled: "Offline" }
            : !item.status && exit === undefined
              ? { success: "Recorded" }
              : undefined
        }
        className={
          !item.status && exit === undefined
            ? "min-w-0 [&_[data-icon=check-circle]]:hidden"
            : "min-w-0"
        }
        contentClassName="min-w-0 space-y-2 select-text [overflow-wrap:anywhere]"
      >
        {item.cwd && (
          <p className="font-mono text-[11px] text-dim">{item.cwd}</p>
        )}
        {command && (
          <ToolResultOutput language="bash" className="rounded-lg px-2.5 py-2">
            {command}
          </ToolResultOutput>
        )}
        {output && (
          <ToolResultOutput language="text">{output}</ToolResultOutput>
        )}
        {exitLabel && !output.endsWith(exitLabel) && (
          <p className={exit ? "text-danger" : "text-dim"}>{exitLabel}</p>
        )}
        {!command && !output && (
          <p className="whitespace-pre-wrap">{item.title}</p>
        )}
      </ToolResult>
    </div>
  );
}

function Commands({ turn, items }: GroupProps) {
  const { t: tr } = useI18n("ui");
  const disclosure = useDisclosure(
    turn,
    "commands",
    items.map((item) => JSON.stringify([item.agentId, item.id])),
  );
  const id = useId();
  const count = items.length;
  const statuses = items.map((c) => phase(c.status, turn, c.exitCode));
  const running = statuses.includes("running");
  const errors = statuses.filter((s) => s === "error").length;
  const summary =
    (running
      ? "Running "
      : statuses.every((s) => s === "success")
        ? "Ran "
        : "") +
    count +
    " commands";
  const expanded = disclosure.open;
  if (count === 1) return <Result turn={turn} item={items[0]} standalone />;
  return (
    <div data-commands={count} className="min-w-0">
      <button
        type="button"
        className="flex min-h-8 max-w-full items-center gap-1.5 rounded-sm text-(length:--text-ui) text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => disclosure.onOpenChange(!expanded)}
      >
        <SquareTerminal className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{summary}</span>
        {errors > 0 ? (
          <span>
            · {errors} {tr("failed")}
          </span>
        ) : (
          statuses.includes("cancelled") && <span>{tr("· Stopped")}</span>
        )}
        <ChevronDown
          aria-hidden="true"
          className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      <div id={id} hidden={!disclosure.open}>
        {disclosure.open &&
          items.map((item) => <Result key={item.id} turn={turn} item={item} />)}
      </div>
    </div>
  );
}

function ToolGroup({ turn, items }: GroupProps) {
  const { t: tr } = useI18n("ui");
  const running = items.some((item) => phase(item.status, turn) === "running");
  const disclosure = useDisclosure(
    turn,
    "traces",
    items.map((item) => JSON.stringify([item.agentId, item.id])),
    running,
  );
  const label =
    items.length + (items.length === 1 ? " tool call" : " tool calls");
  return (
    <AgentActivity
      {...disclosure}
      summary={label}
      maxHeight={220}
      className="w-full min-w-0 text-(length:--text-ui)"
      status={running ? "working" : "complete"}
      renderWorkingStatus={() => <ThinkingShimmer>{label}</ThinkingShimmer>}
      items={items.map((item) => ({
        type: "trace",
        id: item.id,
        kind: "run",
        label: item.title,
        detail: (
          <span className="inline-flex items-center gap-1">
            <Mark status={phase(item.status, turn)} />
            {item.status ?? tr("Recorded")}
          </span>
        ),
      }))}
    />
  );
}

function Plan({ turn, item }: Props) {
  const { t: tr } = useI18n("ui");
  const body = item.detail || item.title;
  const lines = body.split("\n").filter((line) => line.trim());
  const items: TodoItem[] = lines.flatMap((line, index) => {
    const match = /^\s*(?:[-*]|\d+\.)\s+\[([ xX-])\]\s+(.+)$/.exec(line);
    if (!match) return [];
    return [
      {
        id: item.id + ":" + index,
        title: <Markdown text={match[2]} />,
        status:
          match[1] === " "
            ? "pending"
            : match[1] === "-"
              ? "in-progress"
              : "completed",
      },
    ];
  });
  const disclosure = useDisclosure(
    turn,
    "plan",
    [JSON.stringify([item.agentId, item.id])],
    items.some((step) => step.status !== "completed") || !items.length,
  );
  if (items.length && items.length === lines.length)
    return (
      <TodoList
        title={tr("Plan")}
        collapseOnComplete={false}
        items={items}
        className="min-w-0 grayscale"
        {...disclosure}
      />
    );
  return (
    <div className="min-w-0">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2 text-dim"
        aria-expanded={disclosure.open}
        onClick={() => disclosure.onOpenChange(!disclosure.open)}
      >
        {tr("Plan")} <Arrow open={disclosure.open} />
      </Button>
      {disclosure.open && (
        <div className="rounded-[14px] bg-subtle p-3 text-[14px]">
          <Markdown text={body} />
        </div>
      )}
    </div>
  );
}

function Patch({
  turn,
  item,
  path,
  body,
  index,
}: Props & { path?: string; body: string; index: number }) {
  const disclosure = useDisclosure(turn, "patch", [
    JSON.stringify([item.agentId, item.id, index]),
  ]);
  return (
    <div data-patch={path ?? ""}>
      <FileDiff
        file={patchFilename(path)}
        {...patchContent(item.kind, body)}
        copyText={body}
        labels={{ changes: "File changes", applied: "File changes" }}
        {...disclosure}
        status={
          phase(item.status, turn) === "running" ? "streaming" : "complete"
        }
        className="min-w-0"
      />
    </div>
  );
}

function Changes({ turn, item }: Props) {
  return patches(item).map(({ path, body }, index) => (
    <Patch
      key={JSON.stringify([path, index])}
      turn={turn}
      item={item}
      index={index}
      path={path}
      body={body}
    />
  ));
}

function Agent({
  turn,
  agent,
  items,
}: {
  turn: Turn;
  agent: Subagent;
  items: Activity[];
}) {
  const disclosure = useDisclosure(turn, "agent", [agent.id]);
  const status = phase(agent.status, turn);
  return (
    <div
      data-subagent={agent.id}
      className="flex min-w-0 flex-col gap-1 py-2 [overflow-wrap:anywhere]"
    >
      <Button
        variant="ghost"
        className="-mx-1.5 h-10 min-w-0 justify-start gap-2 px-1.5 text-xs font-normal md:pointer-fine:h-7"
        aria-expanded={disclosure.open}
        onClick={() => disclosure.onOpenChange(!disclosure.open)}
      >
        <Mark status={status} />
        <bdi className="min-w-0 flex-1 truncate text-left">{agent.name}</bdi>
        <span className="shrink-0 text-[11px] font-normal text-dim">
          {agent.status}
        </span>
        <Arrow open={disclosure.open} />
      </Button>
      {disclosure.open && (
        <div className="ml-3 min-w-0 space-y-2 border-l border-border py-2 pl-3 text-[14px]">
          {agent.task && (
            <p className="select-text whitespace-pre-wrap text-dim">
              {agent.task}
            </p>
          )}
          <StreamingResponse
            announce={false}
            status={
              status === "running"
                ? "streaming"
                : status === "error"
                  ? "error"
                  : "complete"
            }
            copyText={agent.result}
            labels={{ copy: "Copy agent response" }}
            showActions={!!agent.result}
          >
            <Stream turn={turn} items={items} text={agent.result ?? ""} />
          </StreamingResponse>
        </div>
      )}
    </div>
  );
}

function Agents({
  turn,
  agents,
  items,
}: {
  turn: Turn;
  agents: Subagent[];
  items: Activity[];
}) {
  const { t: tr } = useI18n("ui");
  const disclosure = useDisclosure(
    turn,
    "agents",
    agents.map((a) => a.id),
  );
  const id = useId();
  const running = agents.filter(
    (a) => phase(a.status, turn) === "running",
  ).length;
  const states = agents.map((a) => phase(a.status, turn));
  const summary = running
    ? "running"
    : states.includes("error")
      ? "error"
      : states.includes("cancelled")
        ? "cancelled"
        : "success";
  return (
    <div
      data-agent-panel=""
      className="w-full text-(length:--text-ui) text-muted-foreground"
    >
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={disclosure.open}
          aria-controls={id}
          onClick={() => disclosure.onOpenChange(!disclosure.open)}
          className="group/agents @container/agents flex min-h-8 min-w-0 flex-1 cursor-pointer select-none items-center gap-2 rounded-lg outline-none hover:bg-foreground/4 focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-10"
        >
          <Icon glyph={fork} size={16} />
          <span className="shrink-0 whitespace-nowrap font-medium text-foreground/85">
            {tr("Subagents ·")} {agents.length}
          </span>
          <span className="ms-auto shrink-0">
            <Mark status={summary} />
          </span>
          <span
            role="status"
            className={
              summary === "success"
                ? "sr-only"
                : "truncate @max-[19rem]/agents:sr-only"
            }
          >
            {running
              ? running + " running"
              : summary === "error"
                ? tr("Failed")
                : summary === "cancelled"
                  ? tr("Stopped")
                  : tr("Completed")}
          </span>
          <span className="inline-flex">
            <Arrow open={disclosure.open} />
          </span>
        </button>
      </div>
      <div
        id={id}
        hidden={!disclosure.open}
        className="divide-y px-4 pb-1 motion-safe:animate-in motion-safe:fade-in-0 in-data-chat-composer:max-h-[min(32dvh,18rem)] in-data-chat-composer:overflow-y-auto in-data-chat-composer:overscroll-contain"
      >
        {disclosure.open &&
          agents.map((agent) => (
            <Agent
              key={agent.id}
              turn={turn}
              agent={agent}
              items={items.filter((item) => item.agentId === agent.id)}
            />
          ))}
      </div>
    </div>
  );
}

function Item({ turn, item }: Props) {
  switch (item.kind.toLowerCase()) {
    case "plan":
      return <Plan turn={turn} item={item} />;
    case "changes":
    case "diff":
      return <Changes turn={turn} item={item} />;
    case "code":
      return (
        <Code
          disclosureId={JSON.stringify([item.agentId, item.id])}
          language={item.tool ?? "text"}
          value={item.detail ?? ""}
          file={item.paths?.[0]}
          streaming={phase(item.status, turn) === "running"}
        />
      );
    case "status":
      return <p className="text-[13px] text-dim">{item.title}</p>;
    case "image":
      if (phase(item.status, turn) === "running")
        return (
          <ImageGeneration
            size="fluid"
            className="max-w-52"
            resolution=""
            prompt={item.detail}
            label={item.title}
          />
        );
      return <Result turn={turn} item={item} />;
    default:
      return <Result turn={turn} item={item} />;
  }
}
// Only explicit provider citations become navigable links. Never infer one
// from an arbitrary tool's output. Local icons avoid even a favicon request.
export function citationSources(items: Activity[]) {
  const found = new Map<string, CitationItem>();
  for (const item of items) {
    if (item.kind !== "Citation") continue;
    const raw = item.detail;
    if (
      !raw ||
      raw.length > 2048 ||
      !/^https?:\/\//i.test(raw) ||
      /[\s\\\p{Cc}]/u.test(raw)
    )
      continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    const host = url.hostname.replace(/\.$/, "");
    if (
      url.username ||
      url.password ||
      !host.includes(".") ||
      /^[\d.]+$/.test(host) ||
      host
        .split(".")
        .some(
          (part) => !part || part.length > 63 || !/^[a-z0-9-]+$/i.test(part),
        ) ||
      /\.(?:local|localhost|internal|localdomain|lan|home|invalid|onion)$/i.test(
        host,
      )
    )
      continue;
    url.search = "";
    url.hash = "";
    if (found.has(url.href)) continue;
    const label = item.title.trim().slice(0, 240);
    found.set(url.href, {
      id: String(found.size + 1),
      url: url.href,
      domain: url.host,
      title: label && !/^https?:\/\//i.test(label) ? label : url.pathname,
      icon: <Icon glyph={globe} size={14} />,
    });
  }
  return [...found.values()];
}
function Sources({ turn, items }: GroupProps) {
  const disclosure = useDisclosure(turn, "sources", [
    items[0].agentId ?? "main",
  ]);
  const citations = citationSources(items);
  return citations.length ? (
    <Citations {...disclosure} citations={citations} />
  ) : null;
}
function Stream({
  turn,
  items,
  text,
  visuals,
}: {
  turn: Turn;
  items: Activity[];
  text: string;
  visuals?: ReplyVisuals;
}) {
  const sources = items.filter((item) => item.kind === "Citation");
  const segments = interleave(
    text,
    items.filter((item) => item.kind !== "Citation"),
  );
  return (
    <>
      {segments.map((segment, index) => {
        switch (segment.kind) {
          case "text":
            return (
              <ReplyMarkdown
                key={segment.key}
                offset={segment.offset}
                visuals={visuals}
                disclosureId={JSON.stringify([items[0]?.agentId, segment.key])}
                text={segment.text}
                streaming={live(turn) && index === segments.length - 1}
              />
            );
          case "command":
            return (
              <Commands key={segment.key} turn={turn} items={segment.items} />
            );
          case "trace":
            return (
              <ToolGroup key={segment.key} turn={turn} items={segment.items} />
            );
          case "item":
            return <Item key={segment.key} turn={turn} item={segment.item} />;
          default:
            return null;
        }
      })}
      {!!sources.length && (!text || sources[0].agentId) && (
        <Sources turn={turn} items={sources} />
      )}
    </>
  );
}

function LongCommands({ items, turn }: GroupProps) {
  const { t: tr } = useI18n("ui");
  const { error } = useCore();
  const [now, tick] = useState(Date.now);
  const disclosure = useDisclosure(turn, "long-commands", ["all"]);
  useEffect(() => {
    if (error) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [error]);
  const online = !error;
  const running = items.filter((c) => c.startedAt && now - c.startedAt >= 5000);
  if (!running.length) return null;
  const first = running[0];
  return (
    <details
      data-running-commands=""
      open={disclosure.open}
      className="group/commands @container/commands w-full text-(length:--text-ui) text-muted-foreground"
    >
      <summary
        onClickCapture={(event) => {
          event.preventDefault();
          disclosure.onOpenChange(!disclosure.open);
        }}
        className="flex min-h-10 cursor-pointer list-none select-none items-center gap-2 rounded-2xl px-4 outline-none hover:bg-foreground/4 focus-visible:ring-1 focus-visible:ring-ring sm:min-h-9 [&::-webkit-details-marker]:hidden"
      >
        <SquareTerminal aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/85 @max-[20rem]/commands:shrink @max-[20rem]/commands:truncate">
          {tr("Long-running commands ·")} {running.length}
        </span>
        {online ? (
          <>
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 motion-safe:animate-spin"
            />
            <code
              className="min-w-0 flex-1 truncate text-xs group-open/commands:invisible @max-[20rem]/commands:hidden"
              dir="auto"
            >
              {first.command ?? first.title}
            </code>
            <span className="tabular-nums">
              {elapsed(now - (first.startedAt ?? now))}
            </span>
          </>
        ) : (
          <>
            <WifiOff aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{tr("Offline")}</span>
          </>
        )}
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform group-open/commands:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <ul className="divide-y px-4 pb-1">
        {running.map((item) => (
          <li
            key={JSON.stringify([item.agentId, item.id])}
            className="space-y-1 py-2 [overflow-wrap:anywhere]"
          >
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 text-foreground/90" dir="auto">
                {item.command ?? item.title}
              </code>
              {online && running.length > 1 && (
                <span className="shrink-0 tabular-nums">
                  {elapsed(now - (item.startedAt ?? now))}
                </span>
              )}
            </div>
            {item.detail && (
              <p
                className="font-mono max-h-36 overflow-auto select-text whitespace-pre-wrap"
                dir="auto"
              >
                {item.detail}
              </p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ActivityWidgets({ turn }: { turn: Turn }) {
  const { t: tr } = useI18n("ui");
  const agents = turn.subagents ?? [];
  const activities = mergeInvocations(turn.activities ?? []);
  const commands = activities.filter(
    (item) =>
      item.kind.toLowerCase() === "command" &&
      item.startedAt &&
      phase(item.status, turn) === "running",
  );
  return (
    <>
      {turn.steers?.map((message, index) => (
        <p
          key={index + ":" + message.slice(0, 20)}
          dir="auto"
          className="rounded-lg bg-muted px-3 py-2 select-text whitespace-pre-wrap"
        >
          <span className="mr-2 font-medium text-muted-foreground">
            {tr("Steered")}
          </span>
          {message}
        </p>
      ))}
      {!!agents.length && (
        <Agents turn={turn} agents={agents} items={activities} />
      )}
      {live(turn) && !!commands.length && (
        <LongCommands turn={turn} items={commands} />
      )}
    </>
  );
}

export function ActivityLog({
  turn,
  text,
  visuals,
}: {
  turn: Turn;
  text: string;
  visuals?: ReplyVisuals;
}) {
  const main = (turn.activities ?? []).filter(
    (item) =>
      !item.agentId || !turn.subagents?.some((a) => a.id === item.agentId),
  );
  if (!text && !main.length) return null;
  return (
    <div data-slot="turn-activity" className="min-w-0 [overflow-wrap:anywhere]">
      <Stream turn={turn} items={main} text={text} visuals={visuals} />
    </div>
  );
}
