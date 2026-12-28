import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import { active, type Subagent } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronDown,
  ChevronRight,
  GitFork,
} from "@inf.codes/ui/components/icons";
import { type ReactNode, useContext, useId } from "react";
import { useChatComposer } from "../chats/model";
import { NavigationContext } from "../workbench/context";
import { AgentMark, useAgentLabels } from "./agent-status";
import { useTurnDetails } from "./details";
import { type ChatView, useChatView, useDisclosure } from "./disclosure";
import { QuestionPanel, useQuestionDrafts } from "./interactions";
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
      className="flex min-h-10 max-w-full items-center gap-2 rounded-sm text-left text-(length:--text-ui) leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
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
  view,
  children,
}: {
  agents: Subagent[];
  online: boolean;
  turnId: string;
  view?: ChatView;
  children?: ReactNode;
}) {
  const { t } = useTranslation("chat-renderer");
  const open = useOpenAgent(turnId);
  const labels = useAgentLabels();
  const { open: expanded, onOpenChange: setExpanded } = useDisclosure(
    "agents",
    { view, turnId },
  );
  const listId = useId();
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
    <div
      data-agent-panel=""
      className="ui-card w-full text-(length:--text-ui) text-muted-foreground"
    >
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(!expanded)}
          className="group/agents @container/agents flex min-h-10 min-w-0 flex-1 cursor-pointer select-none items-center gap-2 rounded-2xl px-3 outline-none hover:bg-foreground/4 focus-visible:ring-1 focus-visible:ring-ring md:pointer-fine:min-h-9"
        >
          <GitFork
            aria-hidden="true"
            className="size-3.5 shrink-0 @max-[13rem]/agents:hidden"
          />
          <span className="shrink-0 whitespace-nowrap font-medium text-foreground/85">
            {t("agents.title")} · {agents.length}
          </span>
          <span
            className={
              summary === "running"
                ? "shrink-0"
                : "shrink-0 @min-[19rem]/agents:hidden"
            }
          >
            <AgentMark
              status={summary === "finished" ? "completed" : summary}
              online={online}
            />
          </span>
          <span role="status" className="truncate @max-[19rem]/agents:sr-only">
            {t(`agents.${summary}`, {
              running,
              completed,
              total: agents.length,
            })}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="ml-auto size-3.5 shrink-0 transition-transform group-aria-expanded/agents:rotate-180 motion-reduce:transition-none"
          />
        </button>
        {children}
      </div>
      <ul
        id={listId}
        hidden={!expanded}
        className="divide-y px-4 pb-1 motion-safe:animate-in motion-safe:fade-in-0 in-data-chat-composer:max-h-[min(32dvh,18rem)] in-data-chat-composer:overflow-y-auto in-data-chat-composer:overscroll-contain"
      >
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
    </div>
  );
}

export function useTurnAgents({ state, dispatch }: PluginContext) {
  const { nodeId, id, online } = useChatComposer();
  const view = useChatView({ state, dispatch }, nodeId, id);
  const service = useChatService();
  const turn = service?.turn(state, nodeId, id);
  const { details } = useTurnDetails(
    view ? view.readJournal : dispatch,
    nodeId,
    id,
    !active(turn) ? turn?.id : undefined,
    online,
    active(turn) ? undefined : turn,
  );
  const agents = details?.subagents ?? turn?.subagents;
  if (!turn || !agents?.length) return;
  return { agents, turnId: turn.id, online, view };
}

export function TurnWidgets({ state, dispatch }: PluginContext) {
  const { nodeId, id, online } = useChatComposer();
  const view = useChatView({ state, dispatch }, nodeId, id);
  const service = useChatService();
  const drafts = useQuestionDrafts(state, service);
  const turn = service?.turn(state, nodeId, id);
  if (!turn) return null;
  const commands = active(turn) ? turn.runningCommands : undefined;
  const key = JSON.stringify([nodeId, id, turn.id]);
  return (
    <>
      {commands?.length ? (
        <RunningCommands
          key={`commands-${key}`}
          commands={commands}
          turnId={turn.id}
          view={view}
          online={online}
        />
      ) : null}
      {service && id && turn.question && !turn.question.plugin && (
        <QuestionPanel
          action={service.action}
          drafts={drafts}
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
