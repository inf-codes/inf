import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import { active, type Subagent } from "@inf.codes/plugin-sdk/chat";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CirclePause,
  GitFork,
  LoaderCircle,
  Square,
} from "lucide-react";
import { useChatComposer } from "../chats/model";
import { useTurnDetails } from "./details";

const marks = {
  running: LoaderCircle,
  waiting: CirclePause,
  completed: Check,
  failed: CircleAlert,
  cancelled: Square,
  interrupted: CircleAlert,
};

export function AgentPanel({
  agents,
  online,
}: {
  agents: Subagent[];
  online: boolean;
}) {
  const { t } = useTranslation("chat-renderer");
  if (!agents.length) return null;
  const running = agents.filter((agent) => agent.status === "running").length;
  const completed = agents.filter(
    (agent) => agent.status === "completed",
  ).length;
  const waiting = agents.some((agent) => agent.status === "waiting");
  const failed = agents.some(
    (agent) => agent.status === "failed" || agent.status === "interrupted",
  );
  const summary =
    !online && (running || waiting)
      ? "offline"
      : waiting
        ? "waiting"
        : running
          ? "running"
          : failed
            ? "failed"
            : agents.some((agent) => agent.status === "cancelled")
              ? "cancelled"
              : "finished";
  return (
    <details className="group/agents w-full rounded-xl border border-foreground/10 text-xs text-muted-foreground">
      <summary className="flex min-h-10 cursor-pointer list-none select-none items-center gap-2 rounded-xl px-3 outline-none hover:bg-foreground/4 focus-visible:ring-1 focus-visible:ring-ring sm:min-h-9 [&::-webkit-details-marker]:hidden">
        <GitFork aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/85">
          {t("agents.title")} · {agents.length}
        </span>
        {summary === "running" && (
          <LoaderCircle
            aria-hidden="true"
            className="size-3.5 shrink-0 motion-safe:animate-spin"
          />
        )}
        <span role="status" className="truncate">
          {t(`agents.${summary}`, { running, completed, total: agents.length })}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="ml-auto size-3.5 shrink-0 transition-transform group-open/agents:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <ul className="divide-y divide-border/60 px-3 pb-1 motion-safe:animate-in motion-safe:fade-in-0">
        {agents.map((agent, index) => {
          const progress =
            agent.status === "running" || agent.status === "waiting";
          const Icon = progress && !online ? CirclePause : marks[agent.status];
          return (
            <li
              key={agent.id}
              className="flex min-w-0 flex-col gap-1 py-2 [overflow-wrap:anywhere]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Icon
                  aria-hidden="true"
                  className={`size-3.5 shrink-0 ${agent.status === "running" && online ? "motion-safe:animate-spin" : ""}`}
                />
                <span
                  className="truncate font-medium text-foreground"
                  dir="auto"
                  title={agent.name}
                >
                  {agent.name ?? t("agents.agent", { number: index + 1 })}
                </span>
                <span className="ml-auto shrink-0">
                  {t(
                    progress && !online
                      ? "notConnected"
                      : agent.status === "waiting"
                        ? "agents.waiting"
                        : `status.${agent.status}`,
                  )}
                </span>
              </div>
              {agent.task && (
                <p dir="auto" className="pl-5.5 leading-5 text-foreground/85">
                  {agent.task}
                </p>
              )}
              {agent.result && (
                <p dir="auto" className="pl-5.5 leading-5 whitespace-pre-wrap">
                  {agent.result}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export function Subagents({ state, dispatch }: PluginContext) {
  const { nodeId, id, online } = useChatComposer();
  const service = useChatService();
  const turn = service?.turn(state, nodeId, id);
  const { details } = useTurnDetails(
    dispatch,
    nodeId,
    id,
    !active(turn) ? turn?.id : undefined,
    online,
    true,
  );
  const agents = details?.subagents ?? turn?.subagents;
  if (!turn || !agents?.length) return null;
  return (
    <AgentPanel
      key={JSON.stringify([nodeId, id, turn.id])}
      agents={agents}
      online={online}
    />
  );
}
