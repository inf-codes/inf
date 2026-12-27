import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import { active, type Turn } from "@inf.codes/plugin-sdk/chat";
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
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { CircleStop } from "lucide-react";
import { useContext, useMemo } from "react";
import {
  LastReply,
  SavedReply,
  SurfaceContext,
  useChatComposer,
} from "../chats/model";
import { citationSources, TurnActivity, unmatchedTools } from "./activity";
import { NextAction } from "./controls";
import { useTurnDetails } from "./details";
import { generation } from "./images";
import { Interactions } from "./interactions";
import { AgentPanel } from "./subagents";

function Reasoning({ turn, working }: { turn: Turn; working: boolean }) {
  const { t } = useTranslation("chat-renderer");
  const tools = useMemo(
    () => unmatchedTools(turn.tools, turn.activities),
    [turn.tools, turn.activities],
  );
  const items = useMemo<AgentActivityItem[]>(
    () => [
      ...(turn.thinking
        ? [
            {
              type: "text" as const,
              id: "reasoning",
              content: (
                <div
                  dir="auto"
                  className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {turn.thinking}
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
        detail: t(`tool.${tool.status}`, { defaultValue: tool.status }),
      })),
    ],
    [t, turn.thinking, tools],
  );
  if (!items.length) return null;
  const summary = tools.length
    ? t(turn.thinking ? "reasoningTools" : "tools", {
        total: tools.length,
      })
    : t("thinking");
  return (
    <AgentActivity
      items={items}
      status={working ? "working" : "complete"}
      summary={summary}
      maxHeight={220}
      renderWorkingStatus={() =>
        turn.thinking && !tools.length ? (
          <ReasoningText
            variant="swap"
            phrases={[t("thinkingNow"), t("preparing")]}
          />
        ) : (
          <ThinkingShimmer>{summary}</ThinkingShimmer>
        )
      }
      className="w-full min-w-0 text-[13px]"
    />
  );
}

export function Timeline({ state, dispatch }: PluginContext) {
  const { t, i18n } = useTranslation("chat-renderer");
  const { nodeId, id, online } = useChatComposer();
  const lastReply = useContext(LastReply);
  const saved = useContext(SavedReply);
  const selected = useContext(SurfaceContext)?.delivery?.selector?.choice;
  const service = useChatService();
  const latest = useMemo(
    () => service?.turn(state, nodeId, id),
    [service, state, nodeId, id],
  );
  const turnId = saved?.turnId ?? latest?.id;
  const current = turnId === latest?.id ? latest : undefined;
  const busy = active(current);
  const visible = saved || turnId !== lastReply;
  const { ref, details } = useTurnDetails(
    dispatch,
    nodeId,
    id,
    visible && !busy ? turnId : undefined,
    online,
    !!current,
  );
  const turn = details ?? current;
  const sources = useMemo(
    () => citationSources(turn?.activities),
    [turn?.activities],
  );

  if (!id || !turnId || !visible) return null;
  const text = saved?.text ?? current?.text ?? "";
  const provider = service
    ?.agents(state, nodeId)
    .find((item) => item.id === turn?.choice.provider);
  const label = provider?.name ?? turn?.choice.provider ?? t("reply");
  const working = !!current && current.status === "running" && online;
  const error = turn?.status === "failed" || turn?.status === "interrupted";
  const format = new Intl.NumberFormat(i18n.language);
  const footer = turn &&
    (turn.usage ||
      (!working && turn.status !== "completed") ||
      (current && !busy)) && (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11px] text-muted-foreground">
        {turn.status === "cancelled" && (
          <CircleStop aria-hidden="true" className="size-3.5" />
        )}
        {turn.status !== "completed" && !working && (
          <span role="status">
            {t(busy && !online ? "notConnected" : `status.${turn.status}`)}
          </span>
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
          <NextAction
            key={turnId}
            dispatch={dispatch}
            id={id}
            turn={current}
            provider={provider}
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
      <MessageContent>
        <MessageHeader className="max-w-full">
          <span className="truncate font-medium text-foreground/80">
            {label}
          </span>
          {turn?.choice.model && (
            <span className="truncate">
              {turn.choice.modelName ??
                (selected?.provider === turn.choice.provider &&
                selected?.model === turn.choice.model
                  ? selected?.modelName
                  : null)}
            </span>
          )}
        </MessageHeader>
        <div ref={ref} className="w-full min-w-0 space-y-3 text-[13px]">
          {turn && <Reasoning turn={turn} working={working && !text} />}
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
          {!current && details?.subagents?.length ? (
            <AgentPanel
              agents={details.subagents}
              online={online}
              turnId={turnId}
            />
          ) : null}
          {turn && (
            <TurnActivity
              activities={turn.activities}
              busy={working}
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
          )}
          {details?.truncated && (
            <p className="text-xs text-muted-foreground">
              {t("partialHistory")}
            </p>
          )}
          {text && (
            <StreamingResponse
              status={busy ? "streaming" : error ? "error" : "complete"}
              copyText={text}
              sources={sources}
              announce={false}
              trailingActions={footer}
            >
              <ChatResponse text={text} streaming={busy} />
            </StreamingResponse>
          )}
          {working &&
            !text &&
            !turn?.thinking &&
            !turn?.tools.length &&
            !turn?.activities?.some(generation) && (
              <ThinkingShimmer>
                {t(current?.forkOf ? "forking" : "status.running")}
              </ThinkingShimmer>
            )}
          {service && current?.status === "waiting" && (
            <Interactions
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
      </MessageContent>
    </Message>
  );
}
