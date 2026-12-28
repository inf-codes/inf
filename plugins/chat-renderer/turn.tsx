import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import {
  type AgentInfo,
  active,
  type ChatService,
  type Turn,
} from "@inf.codes/plugin-sdk/chat";
import {
  AgentActivity,
  type AgentActivityItem,
} from "@inf.codes/ui/agents/agent-activity";
import { ReasoningText } from "@inf.codes/ui/agents/loading-states/reasoning-text";
import { ThinkingShimmer } from "@inf.codes/ui/agents/loading-states/thinking-shimmer";
import {
  Message,
  MessageContent,
  MessageHeader,
} from "@inf.codes/ui/agents/message";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { Check, CircleStop } from "@inf.codes/ui/components/icons";
import {
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
import {
  type Message as Entry,
  LastReply,
  SavedReply,
  SurfaceContext,
  useChatComposer,
} from "../chats/model";
import {
  citationSources,
  TurnActivity,
  toolKey,
  unmatchedTools,
} from "./activity";
import { NextAction } from "./controls";
import { useTurnDetails } from "./details";
import { ChatView, ReplyIdentity, useDisclosure } from "./disclosure";
import { generation } from "./images";
import { Permissions } from "./interactions";
import { AgentPanel } from "./subagents";

function ReplyContent({
  turnId,
  children,
}: {
  turnId: string;
  children: ReactNode;
}) {
  return (
    <ReplyIdentity value={turnId}>
      <MessageContent>{children}</MessageContent>
    </ReplyIdentity>
  );
}

function ReplyResponse(props: ComponentProps<typeof StreamingResponse>) {
  const sources = useDisclosure("sources");
  return (
    <StreamingResponse
      {...props}
      sourcesOpen={sources.open}
      onSourcesOpenChange={sources.onOpenChange}
    />
  );
}

function Reasoning({
  thinking,
  tools,
  working,
}: {
  thinking?: string;
  tools: Turn["tools"];
  working: boolean;
}) {
  const { t } = useTranslation("chat-renderer");
  const disclosure = useDisclosure(
    thinking || !tools.length
      ? "reasoning"
      : tools.map((tool) => toolKey(tool.id)),
    { defaultOpen: working },
  );
  const items = useMemo<AgentActivityItem[]>(
    () => [
      ...(thinking
        ? [
            {
              type: "text" as const,
              id: "reasoning",
              content: (
                <div
                  dir="auto"
                  className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {thinking}
                </div>
              ),
            },
          ]
        : []),
      ...tools.map((tool) => ({
        type: "trace" as const,
        id: `tool-${tool.id}`,
        kind: "run",
        label: tool.name,
        detail: (
          <>
            {tool.status === "completed" && (
              <Check aria-hidden="true" className="size-3.5 shrink-0" />
            )}
            {t(`tool.${tool.status}`, { defaultValue: tool.status })}
          </>
        ),
      })),
    ],
    [t, thinking, tools],
  );
  if (!items.length) return null;
  const summary = tools.length
    ? t(thinking ? "reasoningTools" : "tools", {
        total: tools.length,
      })
    : t("thinking");
  return (
    <AgentActivity
      items={items}
      {...disclosure}
      status={working ? "working" : "complete"}
      summary={summary}
      maxHeight={220}
      renderWorkingStatus={() =>
        thinking && !tools.length ? (
          <ReasoningText
            variant="swap"
            phrases={[t("thinkingNow"), t("preparing")]}
          />
        ) : (
          <ThinkingShimmer>{summary}</ThinkingShimmer>
        )
      }
      className="w-full min-w-0 text-(length:--text-ui)"
    />
  );
}

function QueueStatus({
  queue,
  node,
}: {
  queue: NonNullable<Turn["queue"]>;
  node: string;
}) {
  const { t } = useTranslation("chat-renderer");
  const reason =
    queue.scope === "coordinator"
      ? t("queue.coordinator", { node: queue.node })
      : t(`queue.${queue.scope}${queue.limit === 0 ? "Paused" : ""}`, {
          node,
          limit: queue.limit,
        });
  return (
    <span role="status" className="text-xs leading-5">
      {t("queue.position", { position: queue.position, node })} · {reason}
    </span>
  );
}

// Fork and retry permissions are live even after the response itself settles.
const LatestAction = createContext<{ turn: Turn; provider?: AgentInfo } | null>(
  null,
);

function ReplyAction(props: { id: string; dispatch: Dispatch; title: string }) {
  const latest = useContext(LatestAction);
  return latest && <NextAction {...props} {...latest} />;
}

export function Timeline({ state, dispatch }: PluginContext) {
  const { nodeId, id, online } = useChatComposer();
  const lastReply = useContext(LastReply);
  const saved = useContext(SavedReply);
  const view = useContext(ChatView);
  const selected = useContext(SurfaceContext)?.delivery?.selector?.choice;
  const service = useChatService();
  const canBeCurrent = !saved || !lastReply || saved.turnId === lastReply;
  const latest = useMemo(
    () => (canBeCurrent ? service?.turn(state, nodeId, id) : undefined),
    [service, state, nodeId, id, canBeCurrent],
  );
  const turnId = saved?.turnId ?? latest?.id;
  const current = turnId === latest?.id ? latest : undefined;
  const visible = saved || turnId !== lastReply;
  const { ref, details, preview } = useTurnDetails(
    view ? view.readJournal : dispatch,
    nodeId,
    id,
    visible ? turnId : undefined,
    online,
    current,
    !!saved,
  );
  if (!id || !turnId || !visible) return null;
  const turn = details ?? current;
  const choice = turn?.choice;
  const provider =
    choice &&
    service?.agents(state, nodeId).find((item) => item.id === choice.provider);
  // Only the owner's standard Codex entry can identify a legacy reply.
  const responseFormat =
    turn?.responseFormat ??
    (choice?.provider === "codex" ? provider?.responseFormat : undefined);
  return (
    <LatestAction
      value={current && !active(current) ? { turn: current, provider } : null}
    >
      <TurnContent
        dispatch={dispatch}
        id={id}
        nodeId={nodeId}
        turnId={turnId}
        online={online}
        service={service}
        current={current && saved && details ? details : current}
        saved={saved}
        ref={ref}
        details={details}
        preview={saved && details ? undefined : preview}
        providerName={provider?.name}
        responseFormat={responseFormat}
        modelName={
          choice &&
          selected?.provider === choice.provider &&
          selected.model === choice.model
            ? selected.modelName
            : undefined
        }
      />
    </LatestAction>
  );
}

// Snapshots and composer state change throughout a stream. Only the live row
// needs the full turn. Settled rows use immutable details and display names.
const TurnContent = memo(function TurnContent({
  dispatch,
  id,
  nodeId,
  turnId,
  online,
  service,
  current,
  saved,
  ref,
  details,
  preview,
  providerName,
  responseFormat,
  modelName,
}: ReturnType<typeof useTurnDetails> & {
  dispatch: Dispatch;
  id: string;
  nodeId: string;
  turnId: string;
  online: boolean;
  service?: ChatService;
  current?: Turn;
  saved?: Entry;
  providerName?: string;
  responseFormat?: Turn["responseFormat"];
  modelName?: string;
}) {
  const { t, i18n } = useTranslation("chat-renderer");
  const busy = active(current);
  const turn = details ?? current;
  const content = details ?? preview ?? current;
  const legacyTools = useMemo(
    () =>
      unmatchedTools(
        content?.tools.filter((tool) => !tool.position) ?? [],
        content?.activities,
      ),
    [content?.tools, content?.activities],
  );
  const sources = useMemo(
    () => citationSources(content?.activities),
    [content?.activities],
  );

  const text = saved?.text ?? preview?.text ?? current?.text ?? "";
  const label = providerName ?? turn?.choice.provider ?? t("reply");
  const working = !!current && current.status === "running" && online;
  const error = turn?.status === "failed" || turn?.status === "interrupted";
  const format = new Intl.NumberFormat(i18n.language);
  const footer = turn &&
    (turn.usage ||
      (!working && turn.status !== "completed") ||
      (current && !busy)) && (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground">
        {turn.status === "cancelled" && (
          <CircleStop aria-hidden="true" className="size-3.5" />
        )}
        {turn.status === "queued" && turn.queue && online ? (
          <QueueStatus queue={turn.queue} node={nodeId} />
        ) : (
          turn.status !== "completed" &&
          !working && (
            <span role="status">
              {t(
                busy && !online
                  ? "notConnected"
                  : turn.question
                    ? "status.question"
                    : `status.${turn.status}`,
              )}
            </span>
          )
        )}
        {turn.usage && (
          <span>
            {t("usage", {
              input: format.format(turn.usage.input),
              output: format.format(turn.usage.output),
            })}
          </span>
        )}
        {current && !busy && (
          <ReplyAction
            key={turnId}
            dispatch={dispatch}
            id={id}
            title={text.trim().replace(/\s+/gu, " ").slice(0, 80) || label}
          />
        )}
      </div>
    );
  return (
    <Message
      key={turnId}
      from="assistant"
      animateIn={!saved && busy}
      className="[overflow-wrap:anywhere]"
    >
      <ReplyContent turnId={turnId}>
        <MessageHeader className="max-w-full">
          <span className="truncate font-medium text-foreground/80">
            {label}
          </span>
          {turn?.choice.model && (
            <span className="truncate">
              {turn.choice.modelName ?? modelName}
            </span>
          )}
        </MessageHeader>
        <div
          ref={ref}
          className="w-full min-w-0 space-y-3 text-(length:--text-ui)"
        >
          {content && (
            <Reasoning
              thinking={content.thinking}
              tools={legacyTools}
              working={working && !text}
            />
          )}
          {details?.steers.map((message, index) => (
            <p
              key={`${turnId}-steer-${index}-${message.slice(0, 8)}`}
              dir="auto"
              className="rounded-lg bg-muted px-3 py-2 whitespace-pre-wrap"
            >
              <span className="mr-2 font-medium text-muted-foreground">
                {t("steered")}
              </span>
              {message}
            </p>
          ))}
          {!current && details?.subagents?.some((agent) => !agent.position) ? (
            <AgentPanel
              agents={details.subagents.filter((agent) => !agent.position)}
              online={online}
              turnId={turnId}
            />
          ) : null}
          {details?.truncated && (
            <p className="text-xs text-muted-foreground">
              {t("partialHistory")}
            </p>
          )}
          {(content || text) && (
            <ReplyResponse
              status={busy ? "streaming" : error ? "error" : "complete"}
              copyText={text}
              sources={sources}
              announce={false}
              showActions={!!text}
              trailingActions={footer}
            >
              <TurnActivity
                responseFormat={
                  saved && turn?.status === "completed"
                    ? responseFormat
                    : undefined
                }
                activities={content?.activities}
                agents={turn?.subagents ?? preview?.subagents}
                turnId={turnId}
                answer={text}
                textStart={saved ? 0 : (preview ?? current)?.textStart}
                streaming={busy}
                tools={content?.tools}
                runningCommands={content?.runningCommands}
                renderTraces={(tools) => (
                  <Reasoning
                    tools={tools}
                    working={
                      working &&
                      tools.some((tool) =>
                        [
                          "running",
                          "pending",
                          "in_progress",
                          "inProgress",
                        ].includes(tool.status),
                      )
                    }
                  />
                )}
                busy={busy && online}
                imageSource={
                  service &&
                  turn && {
                    action: service.action,
                    dispatch,
                    nodeId,
                    chatId: id,
                    turnId,
                    online,
                    status: turn.status,
                  }
                }
                showSources={!text}
              />
            </ReplyResponse>
          )}
          {working &&
            !text &&
            !turn?.thinking &&
            !turn?.tools.length &&
            !turn?.subagents?.some((agent) => agent.position) &&
            !turn?.activities?.some(generation) && (
              <ThinkingShimmer>
                {t(current?.forkOf ? "forking" : "status.running")}
              </ThinkingShimmer>
            )}
          {service && current?.status === "waiting" && (
            <Permissions
              action={service.action}
              key={current.id}
              turn={current}
              nodeId={nodeId}
              chatId={id}
              online={online}
              dispatch={dispatch}
            />
          )}
          {(!text || busy) && footer}
          {turn?.status === "failed" && (
            <p role="alert">
              {t(`errors.${turn.error}`, {
                defaultValue: t("errors.provider_failed"),
              })}
            </p>
          )}
          {turn?.status === "interrupted" && (
            <p role="alert">{t("interrupted")}</p>
          )}
        </div>
      </ReplyContent>
    </Message>
  );
});
