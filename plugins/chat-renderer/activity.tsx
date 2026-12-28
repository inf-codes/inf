import { registerTranslations, useTranslation } from "@inf.codes/i18n";
import { isObject, type Json } from "@inf.codes/plugin-sdk";
import {
  readTurnPosition,
  type Subagent,
  type Turn,
  type TurnPosition,
} from "@inf.codes/plugin-sdk/chat";
import {
  type AgentCodeLanguage,
  codeLanguage,
} from "@inf.codes/ui/agents/agent-code";
import { type CitationItem, Citations } from "@inf.codes/ui/agents/citations";
import { CodeBlock } from "@inf.codes/ui/agents/code-block";
import { FileDiff, type FileDiffLine } from "@inf.codes/ui/agents/file-diff";
import { AgentProgress } from "@inf.codes/ui/agents/loading-states/agent-progress";
import { type TodoItemStatus, TodoList } from "@inf.codes/ui/agents/todo-list";
import {
  ToolResult,
  ToolResultOutput,
  type ToolResultStatus,
} from "@inf.codes/ui/agents/tool-result";
import { ChevronDown, Globe2, Terminal } from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  memo,
  type ReactNode,
  useId,
  useMemo,
  useState,
} from "react";
import { useDisclosure } from "./disclosure";
import { GeneratedImage, ImageCard } from "./image-generation";
import {
  type Generation,
  generation,
  type ImageSource,
  inlineRaster,
  ReplyImages,
} from "./images";
import en from "./locales/activity.en.json";
import ru from "./locales/activity.ru.json";
import { OriginalLink, originalForLink } from "./original-link";
import { AssistantResponse } from "./response";
import { AgentLaunch } from "./subagents";
import { interleave, type ReplyText } from "./timeline";

const namespace = "provider-activity";
registerTranslations(namespace, { en, ru });

function text(value: Json | undefined, limit = 8192) {
  if (typeof value !== "string") return "";
  return value
    .slice(0, limit)
    .replace(/\r\n?/g, "\n")
    .replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : ""))
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
}

// Only explicit links to public web domains. A local icon prevents even a
// favicon request before the user chooses to visit a source.
export function citationSources(
  activities: Json[] | undefined,
): CitationItem[] {
  const sources = new Map<string, CitationItem>();
  for (const raw of activities ?? []) {
    if (
      !isObject(raw) ||
      raw.kind !== "citation" ||
      typeof raw.url !== "string" ||
      raw.url.length > 2048 ||
      /\p{Cc}/u.test(raw.url)
    )
      continue;
    let url: URL;
    try {
      url = new URL(raw.url);
    } catch {
      continue;
    }
    const host = url.hostname.replace(/\.$/, "");
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password ||
      !host.includes(".") ||
      host.startsWith("[") ||
      /^[\d.]+$/.test(host) ||
      /\.(?:local|localhost|internal)$/i.test(host)
    )
      continue;
    url.search = "";
    url.hash = "";
    if (sources.has(url.href)) continue;
    const title = text(raw.title, 240).trim();
    sources.set(url.href, {
      id: String(sources.size + 1),
      title: title || url.host + (url.pathname === "/" ? "" : url.pathname),
      domain: title ? url.host : undefined,
      url: url.href,
      icon: <Globe2 aria-hidden="true" />,
    });
  }
  return [...sources.values()];
}

// A unified hunk supplies line numbers. Partial output has no reliable cursor.
export function diffLines(diff: string): FileDiffLine[] {
  let old: number | undefined;
  let next: number | undefined;
  const rows = diff.replace(/\n$/, "").split("\n");
  return rows.map((line, index) => {
    const row: FileDiffLine = {
      id: String(index),
      content: line,
      type: "context",
    };
    const header = /^@@ -(\d{1,9})(?:,\d+)? \+(\d{1,9})(?:,\d+)? @@/.exec(line);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      return row;
    }
    if (line.startsWith("diff --git ")) {
      old = undefined;
      next = undefined;
    }
    if (old === undefined && /^(?:---|\+\+\+)\s/.test(line)) return row;
    if (line.startsWith("+")) row.type = "added";
    else if (line.startsWith("-")) row.type = "removed";
    else if (!line.startsWith(" ")) return row;
    row.content = line.slice(1);
    if (row.type !== "added" && old !== undefined) row.oldLine = old++;
    if (row.type !== "removed" && next !== undefined) row.newLine = next++;
    return row;
  });
}

function taskStatus(value: Json | undefined): TodoItemStatus | "failed" {
  switch (value) {
    case "completed":
    case "complete":
      return "completed";
    case "active":
    case "running":
    case "in_progress":
    case "inProgress":
      return "in-progress";
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "failed":
    case "error":
      return "failed";
    default:
      return "pending";
  }
}

function toolStatus(value: Json | undefined): ToolResultStatus | undefined {
  switch (value) {
    case "completed":
    case "complete":
    case "success":
    case "done":
      return "success";
    case "active":
    case "running":
    case "in_progress":
    case "inProgress":
    case "started":
      return "running";
    case "failed":
    case "error":
      return "error";
    case "cancelled":
    case "canceled":
    case "interrupted":
    case "declined":
    case "denied":
      return "cancelled";
    default:
      return;
  }
}

interface Tool {
  kind: "tool";
  key: string;
  position?: TurnPosition;
  command?: string;
  title?: string;
  output: string;
  status?: ToolResultStatus;
}
interface ImageBlock {
  kind: "imageGeneration";
  key: string;
  position?: TurnPosition;
  value: Generation;
}
type Block =
  | ImageBlock
  | Tool
  | {
      kind: "diff" | "code";
      key: string;
      body: string;
      file?: string;
      language: AgentCodeLanguage;
    }
  | {
      kind: "image";
      key: string;
      value: NonNullable<ReturnType<typeof inlineRaster>>;
    };

type Marker =
  | { kind: "plan"; key: string }
  | { kind: "progress"; key: string }
  | { kind: "subagent"; key: string; agent: Subagent; index: number };
type Entry = (
  | Block
  | { kind: "trace"; key: string; tool: Turn["tools"][number] }
  | Marker
) & { position?: TurnPosition };

export function toolKey(id: string) {
  return JSON.stringify(["tool", id]);
}

export function projectActivities(
  activities: Json[] | undefined,
  calls: Turn["tools"] = [],
  agents: Subagent[] = [],
  running: Turn["runningCommands"] = [],
) {
  const blocks: Entry[] = [];
  const tools = new Map<string, Tool>();
  const images = new Map<string, ImageBlock>();
  const occurrences = new Map<string, number>();
  // A full journal can prepend rows missing from the live window. Only
  // disambiguate repeats at the same position, never count unrelated rows.
  function occurrence(
    kind: string,
    id: string,
    position?: TurnPosition,
    file?: string,
  ) {
    // A single edit can report several files under one invocation ID.
    const key = JSON.stringify([
      kind,
      id,
      position?.offset,
      position?.order,
      file,
    ]);
    const index = occurrences.get(key) ?? 0;
    occurrences.set(key, index + 1);
    return `${key}:${index}`;
  }
  let steps: {
    id: string;
    title: string;
    status: ReturnType<typeof taskStatus>;
  }[] = [];
  let plan = "";
  let progress = "";
  let planPosition: TurnPosition | undefined;
  let progressPosition: TurnPosition | undefined;

  for (const row of activities ?? []) {
    if (!isObject(row)) continue;
    const body = text(row.text);
    const id = typeof row.id === "string" ? row.id : "";
    const position = readTurnPosition(row.position);
    switch (row.kind) {
      case "command":
      case "output":
      case "result": {
        if (!body) break;
        const result = row.kind === "result";
        let tool = id ? tools.get(id) : undefined;
        if (!tool) {
          tool = {
            kind: "tool",
            key: id ? toolKey(id) : occurrence(row.kind, id, position),
            output: "",
            position,
          };
          blocks.push(tool);
          if (id) tools.set(id, tool);
        }
        const status = toolStatus(row.status);
        if (status) tool.status = status;
        if (row.kind === "command") tool.command = body;
        else {
          const label = text(row.title, 128).trim();
          if (label) tool.title = label;
          // Snapshots can be shorter than the previous output. Never dedupe
          // real deltas, even when the same chunk arrives twice in a row.
          if (result) {
            if (!tool.command || tool.output !== body)
              tool.output += (tool.output ? "\n" : "") + body;
          } else if (row.snapshot === true) tool.output = body;
          else if (
            row.snapshot === undefined &&
            tool.output &&
            body.startsWith(tool.output) &&
            (body.length > tool.output.length ||
              tool.status === "success" ||
              tool.status === "error")
          )
            tool.output = body;
          else tool.output += body;
        }
        break;
      }
      case "status":
        if (body.trim()) {
          progress = body.trim();
          progressPosition = position;
        }
        break;
      case "plan": {
        const items = Array.isArray(row.steps)
          ? row.steps.slice(0, 32).flatMap((step, index) => {
              if (!isObject(step)) return [];
              const title = text(step.text, 512).trim();
              return title
                ? [
                    {
                      id: String(index),
                      title,
                      status: taskStatus(step.status),
                    },
                  ]
                : [];
            })
          : [];
        if (items.length) steps = items;
        if (body.trim()) plan = body;
        if (items.length || body.trim()) planPosition = position;
        break;
      }
      case "code":
      case "diff": {
        if (!body.trim()) break;
        const file =
          typeof row.path === "string" &&
          !/[\\/:?#%\p{Cc}]/u.test(row.path) &&
          !/^\.{1,2}$/.test(row.path)
            ? text(row.path, 256) || undefined
            : undefined;
        const language =
          codeLanguage(text(row.language, 32)) ??
          codeLanguage(file?.split(".").at(-1) ?? "") ??
          "text";
        const key = occurrence(row.kind, id, position, file);
        blocks.push({ kind: row.kind, key, body, file, language, position });
        break;
      }
      case "imageGeneration": {
        const value = generation(row);
        if (!value) break;
        const previous = images.get(value.id);
        if (previous) previous.value = value;
        else {
          const block: ImageBlock = {
            kind: "imageGeneration",
            key: JSON.stringify(["imageGeneration", value.id]),
            value,
            position,
          };
          images.set(value.id, block);
          blocks.push(block);
        }
        break;
      }
      case "image": {
        const value = inlineRaster(row.image);
        if (value)
          blocks.push({
            kind: "image",
            key: occurrence(row.kind, id, position),
            value,
            position,
          });
        break;
      }
    }
  }
  if (steps.length || plan)
    blocks.unshift({ kind: "plan", key: "plan", position: planPosition });
  if (progress)
    blocks.push({
      kind: "progress",
      key: "progress",
      position: progressPosition,
    });
  // A noisy command can outlive both live windows. Keep its original
  // disclosure and position even if all that remains is its output.
  for (const command of running) {
    let tool = tools.get(command.id);
    if (!tool) {
      tool = {
        kind: "tool",
        key: toolKey(command.id),
        output: "",
      };
      tools.set(command.id, tool);
      blocks.push(tool);
    }
    tool.command ??= command.text;
    tool.output ||= command.output ?? "";
    tool.status ??= "running";
    tool.position ??= command.position;
  }
  // The provider can send the status on the generic call instead of on
  // the command row. Merge it before hiding the duplicate presentation.
  for (const call of calls) {
    const tool = tools.get(call.id);
    if (tool && (!tool.status || tool.status === "running"))
      tool.status = toolStatus(call.status) ?? tool.status;
  }
  for (const tool of unmatchedTools(calls, activities)) {
    if (tool.position && !tools.has(tool.id))
      blocks.push({
        kind: "trace",
        key: toolKey(tool.id),
        position: tool.position,
        tool,
      });
  }
  for (const [index, agent] of agents.entries()) {
    if (agent.position)
      blocks.push({
        kind: "subagent",
        key: `agent-${agent.id}`,
        position: agent.position,
        agent,
        index,
      });
  }
  return { blocks, steps, plan, progress };
}

// A provider can publish a generic tool status and a rich activity for
// the same item. Correlate by ID only. Two identical shell commands may
// legitimately run twice, once on either side of another activity.
export function unmatchedTools(
  tools: Turn["tools"],
  activities: Json[] | undefined,
) {
  if (!tools.length) return tools;
  const detailed = new Set<string>();
  for (const row of activities ?? []) {
    if (!isObject(row) || typeof row.id !== "string" || !row.id) continue;
    if (
      (row.kind === "command" ||
        row.kind === "output" ||
        row.kind === "result" ||
        row.kind === "code" ||
        row.kind === "diff") &&
      text(row.text)
    )
      detailed.add(row.id);
    if (row.kind === "image" && inlineRaster(row.image)) detailed.add(row.id);
    if (row.kind === "imageGeneration" && generation(row)) detailed.add(row.id);
  }
  return tools.filter((tool) => !detailed.has(tool.id));
}

interface CommandRun {
  kind: "commands";
  key: string;
  commands: Tool[];
}

interface TraceRun {
  kind: "traces";
  key: string;
  tools: Turn["tools"];
}

export function groupCommands(blocks: (Entry | ReplyText)[]) {
  const groups: (Block | ReplyText | CommandRun | TraceRun | Marker)[] = [];
  for (const block of blocks) {
    const previous = groups.at(-1);
    if (block.kind === "trace") {
      if (previous?.kind === "traces") previous.tools.push(block.tool);
      else groups.push({ kind: "traces", key: block.key, tools: [block.tool] });
      continue;
    }
    if (block.kind !== "tool" || !block.command) {
      groups.push(block);
      continue;
    }
    if (previous?.kind === "commands") previous.commands.push(block);
    else groups.push({ kind: "commands", key: block.key, commands: [block] });
  }
  return groups;
}

function Commands({ commands, busy }: { commands: Tool[]; busy: boolean }) {
  const { t } = useTranslation(namespace);
  const { open: expanded = false, onOpenChange: setExpanded } = useDisclosure(
    commands.map((command) => command.key),
  );
  const id = useId();
  const grouped = commands.length > 1;
  const running = busy && commands.some((item) => item.status === "running");
  const failed = commands.filter((item) => item.status === "error").length;
  const stopped = commands.some((item) => item.status === "cancelled");
  const finished = commands.every((item) => item.status === "success");
  const label = running
    ? "runningCommands"
    : finished
      ? "ranCommands"
      : "commands";
  return (
    <div className="min-w-0">
      {grouped && (
        <button
          type="button"
          className="flex min-h-8 max-w-full items-center gap-1.5 rounded-sm text-(length:--text-ui) text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          <Terminal className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t(label, { count: commands.length })}</span>
          {failed > 0 ? (
            <span>· {t("failedCount", { count: failed })}</span>
          ) : (
            stopped && <span>· {t("stopped")}</span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`}
          />
        </button>
      )}
      <div id={id} hidden={grouped && !expanded}>
        {commands.map((block) => (
          <ActivityBlock
            key={block.key}
            block={block}
            busy={busy}
            grouped={grouped}
          />
        ))}
      </div>
    </div>
  );
}

const ActivityBlock = memo(function ActivityBlock({
  block,
  busy,
  grouped,
}: {
  block: Exclude<Block, ImageBlock>;
  busy: boolean;
  grouped?: boolean;
}) {
  const { t } = useTranslation(namespace);
  const disclosure = useDisclosure(
    block.kind === "tool" && !grouped ? [block.key] : block.key,
  );
  if (block.kind === "tool") {
    const active = busy && block.status === "running";
    const reported = block.status && (block.status !== "running" || active);
    const status = reported ? block.status : "success";
    return (
      <ToolResult
        kind={block.command ? "terminal" : "custom"}
        title={block.command ? t("command") : block.title || t("output")}
        tool={block.command?.split("\n", 1)[0] ?? null}
        status={status}
        open={disclosure.open ?? false}
        defaultOpen={false}
        collapseOnComplete={false}
        onOpenChange={disclosure.onOpenChange}
        labels={reported ? undefined : { success: t("recorded") }}
        copyText={block.output || block.command}
        className={
          reported ? "min-w-0" : "min-w-0 [&_.lucide-circle-check]:hidden"
        }
        contentClassName="min-w-0 space-y-2 [overflow-wrap:anywhere]"
      >
        {block.command && (
          <ToolResultOutput language="bash" className="rounded-lg px-2.5 py-2">
            {block.command}
          </ToolResultOutput>
        )}
        {block.output && (
          <ToolResultOutput language="text">{block.output}</ToolResultOutput>
        )}
      </ToolResult>
    );
  }
  if (block.kind === "image") return <ImageCard picture={block.value} />;
  if (block.kind === "diff")
    return (
      <FileDiff
        {...disclosure}
        file={block.file ?? t("changes")}
        language={block.language}
        lines={diffLines(block.body)}
        status="complete"
        copyText={block.body}
        className="min-w-0"
        labels={{ applied: t("changes") }}
      />
    );
  return (
    <CodeBlock
      language={block.language}
      code={block.body}
      filename={block.file}
      wrap
      className="min-w-0"
    />
  );
});

function ActivityPlan(props: ComponentProps<typeof TodoList>) {
  const { open, onOpenChange } = useDisclosure("plan");
  return (
    <TodoList
      {...props}
      open={open ?? props.items.some((step) => step.status !== "completed")}
      onOpenChange={onOpenChange}
    />
  );
}

function ActivitySources(props: ComponentProps<typeof Citations>) {
  const disclosure = useDisclosure("sources");
  return <Citations {...props} {...disclosure} />;
}

export function TurnActivity({
  activities,
  agents,
  turnId,
  answer = "",
  textStart,
  streaming = false,
  tools,
  runningCommands,
  renderTraces,
  busy,
  imageSource,
  showSources = false,
}: {
  activities: Json[] | undefined;
  agents?: Subagent[];
  turnId?: string;
  answer?: string;
  textStart?: number;
  streaming?: boolean;
  tools?: Turn["tools"];
  runningCommands?: Turn["runningCommands"];
  renderTraces?: (tools: Turn["tools"]) => ReactNode;
  busy: boolean;
  imageSource?: ImageSource;
  showSources?: boolean;
}) {
  const { t } = useTranslation(namespace);
  const { blocks, steps, plan, progress } = useMemo(
    () => projectActivities(activities, tools, agents, runningCommands),
    [activities, tools, agents, runningCommands],
  );
  const sources = useMemo(
    () => (showSources ? citationSources(activities) : []),
    [activities, showSources],
  );
  // The parent keys the reply by node, chat and turn. Never share original
  // bytes with another reply, even if it also has an "image-1".
  const [originals] = useState(() => new ReplyImages());
  const source = imageSource && { ...imageSource, originals };
  const images = blocks.flatMap((block) =>
    block.kind === "imageGeneration" ? [block.value] : [],
  );
  const renderFileLink =
    source && images.length
      ? (path: string, label: ReactNode) => {
          const image = originalForLink(path, images);
          return (
            image && (
              <OriginalLink key={image.id} image={image} source={source}>
                {label}
              </OriginalLink>
            )
          );
        }
      : undefined;
  if (!blocks.length && !answer && !sources.length) return null;
  const rows = groupCommands(interleave(blocks, answer, textStart));

  const planBlock = (
    <Fragment key="plan">
      {steps.length > 0 && (
        <ActivityPlan
          title={t("plan")}
          labels={
            steps.some((step) => step.status === "failed")
              ? { cancelled: t("stopped") }
              : undefined
          }
          items={steps.map((step) =>
            step.status === "failed"
              ? { ...step, status: "cancelled" as const, detail: t("failed") }
              : { ...step, status: step.status },
          )}
          className="min-w-0 grayscale"
        />
      )}
      {plan && (
        <p dir="auto" className="text-sm leading-5 whitespace-pre-wrap">
          {plan}
        </p>
      )}
    </Fragment>
  );
  const progressBlock = (
    <div
      key="progress"
      className="@container flex min-w-0 flex-wrap items-center justify-between gap-3"
    >
      {busy ? (
        <AgentProgress
          key={progress}
          label={progress}
          className="max-w-full gap-2 text-(length:--text-ui) [&>span:nth-child(2)]:min-w-0"
        />
      ) : (
        <p
          dir="auto"
          className="text-xs whitespace-pre-wrap text-muted-foreground"
        >
          {progress}
        </p>
      )}
    </div>
  );
  return (
    <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      {rows.map((block, index) => {
        switch (block.kind) {
          case "text":
            return (
              <AssistantResponse
                key={block.key}
                replyId={turnId}
                text={block.body}
                textStart={block.start}
                streaming={streaming && index === rows.length - 1}
                renderFileLink={renderFileLink}
              />
            );
          case "traces":
            return (
              <Fragment key={block.key}>{renderTraces?.(block.tools)}</Fragment>
            );
          case "plan":
            return planBlock;
          case "subagent":
            return (
              turnId && (
                <AgentLaunch
                  key={block.key}
                  agent={block.agent}
                  index={block.index}
                  turnId={turnId}
                />
              )
            );
          case "progress":
            return progressBlock;
          case "commands":
            return (
              <Commands key={block.key} commands={block.commands} busy={busy} />
            );
          case "imageGeneration":
            return (
              <GeneratedImage
                key={block.key}
                image={block.value}
                source={source}
              />
            );
          default:
            return <ActivityBlock key={block.key} block={block} busy={busy} />;
        }
      })}
      {sources.length > 0 && (
        <ActivitySources citations={sources} title={t("sources")} />
      )}
    </div>
  );
}
