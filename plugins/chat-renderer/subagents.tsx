import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import { active, type Subagent } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import { ChevronDown, ChevronRight, GitFork, LoaderCircle } from "lucide-react";
import { useContext } from "react";
import { useChatComposer } from "../chats/model";
import { NavigationContext } from "../workbench/context";
import { AgentMark, useAgentLabels } from "./agent-status";
import { useTurnDetails } from "./details";

export function AgentPanel({
  agents,
  online,
  turnId,
}: {
  agents: Subagent[];
  online: boolean;
  turnId: string;
}) {
  const { t } = useTranslation("chat-renderer");
  const { nodeId, id } = useChatComposer();
  const navigation = useContext(NavigationContext);
  const labels = useAgentLabels();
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
          return (
            <li
              key={agent.id}
              className="flex min-w-0 flex-col gap-1 py-2 [overflow-wrap:anywhere]"
            >
              <Button
                type="button"
                variant="ghost"
                className="-mx-1.5 h-10 min-w-0 justify-start gap-2 px-1.5 text-xs font-normal md:pointer-fine:h-7"
                disabled={!id || !navigation}
                onClick={() =>
                  id &&
                  navigation?.select({
                    nodeId,
                    id,
                    subagent: { turnId, id: agent.id },
                  })
                }
              >
                <AgentMark status={agent.status} online={online} />
                <span
                  className="truncate font-medium text-foreground"
                  dir="auto"
                  title={agent.name}
                >
                  {labels.name(agent, index)}
                </span>
                <span className="ml-auto shrink-0">
                  {labels.status(agent.status, online)}
                </span>
                <ChevronRight className="size-3" aria-hidden="true" />
              </Button>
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
      turnId={turn.id}
      agents={agents}
      online={online}
    />
  );
}
