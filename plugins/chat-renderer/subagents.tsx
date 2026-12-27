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
import { QuestionPanel } from "./interactions";
import { RunningCommands } from "./running-commands";

function useOpenAgent(turnId: string) {
  const { nodeId, id } = useChatComposer();
  const navigation = useContext(NavigationContext);
  if (!id || !navigation) return;
  return (agent: Subagent) =>
    navigation.select({ nodeId, id, subagent: { turnId, id: agent.id } });
}

export function AgentLaunch({
  agent,
  index,
  turnId,
}: {
  agent: Subagent;
  index: number;
  turnId: string;
}) {
  const { t } = useTranslation("chat-renderer");
  const { online } = useChatComposer();
  const open = useOpenAgent(turnId);
  const labels = useAgentLabels();
  return (
    <button
      type="button"
      className="flex min-h-10 max-w-full items-center gap-2 rounded-sm text-left text-[13px] leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
      disabled={!open}
      onClick={() => open?.(agent)}
      title={agent.task}
    >
      <GitFork aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0">
        {t("agents.launched")}{" "}
        <bdi className="font-medium text-foreground/90">
          {labels.name(agent, index)}
        </bdi>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <AgentMark status={agent.status} online={online} />
        {labels.status(agent.status, online)}
      </span>
      <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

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
  const open = useOpenAgent(turnId);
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
                disabled={!open}
                onClick={() => open?.(agent)}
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

export function TurnWidgets({ state, dispatch }: PluginContext) {
  const { nodeId, id, online } = useChatComposer();
  const service = useChatService();
  const turn = service?.turn(state, nodeId, id);
  const { details } = useTurnDetails(
    dispatch,
    nodeId,
    id,
    !active(turn) ? turn?.id : undefined,
    online,
    active(turn) ? undefined : turn,
  );
  if (!turn) return null;
  const agents = details?.subagents ?? turn.subagents;
  const commands = active(turn) ? turn.runningCommands : undefined;
  const key = JSON.stringify([nodeId, id, turn.id]);
  return (
    <>
      {agents?.length ? (
        <AgentPanel
          key={key}
          turnId={turn.id}
          agents={agents}
          online={online}
        />
      ) : null}
      {commands?.length ? (
        <RunningCommands
          key={`commands-${key}`}
          commands={commands}
          online={online}
        />
      ) : null}
      {service && id && turn.question && !turn.question.plugin && (
        <QuestionPanel
          action={service.action}
          turn={turn}
          nodeId={nodeId}
          chatId={id}
          online={online}
          dispatch={dispatch}
        />
      )}
    </>
  );
}
