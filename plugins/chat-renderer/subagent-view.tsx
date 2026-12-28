import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import {
  active,
  type Subagent,
  type SubagentEntry,
  type SubagentLog,
} from "@inf.codes/plugin-sdk/chat";
import { MessageScroller } from "@inf.codes/ui/agents/message";
import { Button } from "@inf.codes/ui/components/button";
import { ChevronDown, Play } from "@inf.codes/ui/components/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatRow } from "../chats/model";
import { type Selection, useWorkbench } from "../workbench/context";
import { TurnActivity } from "./activity";
import { AgentMark, useAgentLabels } from "./agent-status";
import { ReplyIdentity, useDetails } from "./disclosure";

type Props = PluginContext & {
  chat: ChatRow;
  child: NonNullable<Selection["subagent"]>;
};

function useAgentLog({ chat, child, state, dispatch }: Props) {
  const service = useChatService();
  const {
    nodeId,
    item: { id },
    online,
  } = chat;
  const { turnId, id: agentId } = child;
  const latest = service?.turn(state, nodeId, id);
  const turn = latest?.id === turnId ? latest : undefined;
  const live = active(turn);
  const snapshot = turn?.subagents?.find((item) => item.id === agentId);
  const [response, setResponse] = useState<{
    dispatch: typeof dispatch;
    service: typeof service;
    live: boolean;
    log: SubagentLog;
  }>();
  const record =
    response?.dispatch === dispatch &&
    response.service === service &&
    (response.live === live || snapshot)
      ? response.log
      : undefined;
  const [failed, setFailed] = useState(false);
  const refresh = useRef<() => void>(null);

  // Only the open child reads the journal. Keep one request in flight and
  // coalesce bursts without postponing updates until the provider goes quiet.
  useEffect(() => {
    if (!online || !service) return;
    let disposed = false;
    let busy = false;
    let queued = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!service || disposed) return;
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      queued = false;
      setFailed(false);
      try {
        let next: SubagentLog | undefined;
        if (service.subagentLog) {
          next = await service.subagentLog(
            dispatch,
            nodeId,
            id,
            turnId,
            agentId,
            live,
          );
        } else if (!live) {
          const details = await service.details(dispatch, nodeId, id, turnId);
          const agent = details?.subagents?.find((item) => item.id === agentId);
          if (details?.id === turnId && agent)
            next = { agent, entries: [], truncated: details.truncated };
        } else return;
        if (disposed) return;
        if (next?.agent.id === agentId)
          setResponse({ dispatch, service, live, log: next });
        else setFailed(true);
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        if (!disposed)
          timer = setTimeout(() => {
            busy = false;
            if (queued) void read();
          }, 400);
      }
    }
    refresh.current = read;
    return () => {
      disposed = true;
      clearTimeout(timer);
      refresh.current = null;
    };
  }, [service, dispatch, nodeId, id, turnId, agentId, live, online]);

  // The compact summary omits source. An edit can keep the same step id and
  // status while its patch changes, so also observe the journal revision.
  const revision =
    live &&
    (snapshot?.step
      ? JSON.stringify([
          snapshot.status,
          snapshot.step,
          snapshot.step.kind === "edit" &&
          (snapshot.status === "running" || snapshot.status === "waiting")
            ? turn?.activityRevision
            : undefined,
        ])
      : turn?.activityRevision);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) refresh.current?.();
    });
    return () => {
      active = false;
    };
  }, [revision, service, dispatch, online, live]);

  const agent = snapshot
    ? { ...snapshot, name: snapshot.name ?? record?.agent.name }
    : record?.agent;
  const entries = [...(record?.entries ?? [])];
  // Snapshots arrive before a fresh journal read, and outlive its byte cap.
  const step = snapshot?.step ?? record?.agent.step;
  if (step) {
    const index = entries.findIndex((entry) => entry.step?.id === step.id);
    if (index < 0) entries.push({ step, status: step.status });
    else if (
      entries[index].status === "running" ||
      entries[index].status === "waiting"
    ) {
      entries[index] = { ...entries[index], step, status: step.status };
    }
  }
  return {
    agent,
    task: snapshot?.task ?? record?.agent.task,
    result: snapshot?.result ?? record?.agent.result,
    entries,
    loaded: !!record,
    truncated: record?.truncated,
    failed: online && (failed || !service),
    retry: service ? () => refresh.current?.() : undefined,
    waiting: turn?.status === "waiting",
    index: Math.max(
      0,
      turn?.subagents?.findIndex((item) => item.id === agentId) ?? 0,
    ),
  };
}

function ActivityLog({
  entries,
  agent,
  turnId,
  online,
  loaded,
}: {
  entries: SubagentEntry[];
  agent: Subagent;
  turnId: string;
  online: boolean;
  loaded: boolean;
}) {
  const { t, i18n } = useTranslation("chat-renderer");
  const { open, summary } = useDetails(`agent-log:${agent.id}`, {
    turnId,
    defaultOpen: true,
  });
  const labels = useAgentLabels();
  const time = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { timeStyle: "medium" }),
    [i18n.language],
  );
  const running = agent.status === "running" || agent.status === "waiting";
  if (!entries.length && !loaded) return null;
  return (
    <details open={open} className="group/log">
      <summary
        {...summary}
        className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:pointer-fine:min-h-7 [&::-webkit-details-marker]:hidden"
      >
        {t("agents.activity")}
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 -rotate-90 group-open/log:rotate-0 motion-safe:transition-transform"
        />
      </summary>
      <ol className="text-(length:--text-ui) leading-5">
        {entries.map(({ step, status: state, at, blocks }, index) => {
          const pending = state === "running" || state === "waiting";
          const status =
            step && !running && pending
              ? agent.status === "cancelled"
                ? "cancelled"
                : "interrupted"
              : state;
          const start = !step && status === "running";
          const label = step
            ? labels.step(step)
            : start
              ? t(index === 0 ? "agents.started" : "agents.resumed")
              : labels.status(status, true);
          return (
            <li
              key={step ? step.id : `state-${index}-${status}`}
              className="min-w-0 space-y-1 py-1.5"
            >
              <div className="flex items-start gap-2.5">
                {at && (
                  <time
                    dateTime={new Date(at).toISOString()}
                    className="shrink-0 text-xs leading-5 tabular-nums text-muted-foreground"
                  >
                    {time.format(at)}
                  </time>
                )}
                {start ? (
                  <Play
                    aria-hidden="true"
                    className="mt-1 size-3.5 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <AgentMark
                    status={status}
                    online={!step || online}
                    className="mt-1 text-muted-foreground"
                  />
                )}
                <span className="min-w-0" dir="auto">
                  {label}
                </span>
                {step && (
                  <span
                    className={
                      status === "completed"
                        ? "sr-only"
                        : "ml-auto text-right text-xs leading-5 text-muted-foreground"
                    }
                  >
                    {labels.status(status, online)}
                  </span>
                )}
              </div>
              {blocks?.length ? (
                <ReplyIdentity value={step && [turnId, agent.id, step.id]}>
                  <TurnActivity
                    activities={blocks.map((block) => ({ ...block, status }))}
                    busy={pending && running}
                  />
                </ReplyIdentity>
              ) : null}
            </li>
          );
        })}
      </ol>
      {loaded && !entries.some((entry) => entry.step) && (
        <p className="py-1.5 text-xs text-muted-foreground">
          {t(running ? "agents.pendingSteps" : "agents.noSteps")}
        </p>
      )}
    </details>
  );
}

export function SubagentView(props: Props) {
  const { t } = useTranslation("chat-renderer");
  const { select } = useWorkbench();
  const labels = useAgentLabels();
  const { nodeId, item, online } = props.chat;
  const {
    agent,
    task,
    result,
    entries,
    loaded,
    truncated,
    failed,
    retry,
    waiting,
    index,
  } = useAgentLog(props);
  return (
    <MessageScroller
      label={t("agents.activity")}
      className="min-h-0 flex-1"
      smooth={false}
      viewportClassName="px-4 py-5 sm:px-[max(1.5rem,var(--chat-gutter))] sm:py-7"
      contentClassName="mx-auto w-full max-w-3xl space-y-6 text-(length:--text-ui) [overflow-wrap:anywhere]"
    >
      {agent && (
        <>
          <div className="flex items-center gap-2">
            <AgentMark
              status={agent.status}
              online={online}
              className="size-4"
            />
            <h1 className="min-w-0 text-base font-medium" dir="auto">
              {labels.name(agent, index)}
            </h1>
            <span
              role="status"
              className="ml-auto shrink-0 text-xs text-muted-foreground"
            >
              {labels.status(agent.status, online)}
            </span>
          </div>
          {task && (
            <section className="space-y-1.5">
              <h2 className="text-xs font-medium text-muted-foreground">
                {t("agents.task")}
              </h2>
              <p dir="auto" className="whitespace-pre-wrap leading-5">
                {task}
              </p>
            </section>
          )}
          <ActivityLog
            entries={entries}
            agent={agent}
            turnId={props.child.turnId}
            online={online}
            loaded={loaded}
          />
          {truncated && (
            <p className="text-xs text-muted-foreground">
              {t("partialHistory")}
            </p>
          )}
          {result && (
            <section className="space-y-1.5">
              <h2 className="text-xs font-medium text-muted-foreground">
                {t("agents.result")}
              </h2>
              <p dir="auto" className="whitespace-pre-wrap leading-5">
                {result}
              </p>
            </section>
          )}
        </>
      )}
      {!online ? (
        <p role="status" className="text-muted-foreground">
          {t("agents.historyOffline")}
        </p>
      ) : failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          {t("agents.unavailable")}
          {retry && (
            <Button variant="outline" onClick={retry}>
              {t("retry")}
            </Button>
          )}
        </div>
      ) : (
        !agent && <p role="status">{t("loading")}</p>
      )}
      {online && waiting && (
        <Button
          variant="outline"
          className="h-auto min-h-10 max-w-full whitespace-normal text-(length:--text-ui)"
          onClick={() => select({ nodeId, id: item.id })}
        >
          {t("agents.parentWaiting")}
        </Button>
      )}
    </MessageScroller>
  );
}
