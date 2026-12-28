import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import type { Turn } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import { ChevronDown, GitFork } from "@inf.codes/ui/components/icons";
import { cn } from "@inf.codes/ui/lib/utils";
import { useId, useState } from "react";
import { AgentMark, useAgentLabels } from "../chat-renderer/agent-status";
import type { ChatRow } from "../chats/model";
import type { Navigation } from "../workbench/context";

const byId = new Intl.Collator("en", { numeric: true });

// The mobile drawer unmounts on close. Remember only explicit folds, scoped
// to this connection, computer and chat. A new turn starts expanded.
const folded = new WeakMap<Dispatch, Map<string, string>>();

export function SubagentRows({
  row,
  turn,
  selected,
  select,
  dispatch,
}: {
  row: ChatRow;
  turn: Turn;
  dispatch?: Dispatch;
} & Pick<Navigation, "selected" | "select">) {
  const { t } = useTranslation("chat-renderer");
  const { t: list } = useTranslation("chat-list");
  const labels = useAgentLabels();
  const { nodeId, item, online } = row;
  const listId = useId();
  const [collapsed, setCollapsed] = useState(
    () => !!dispatch && folded.get(dispatch)?.get(row.key) === turn.id,
  );
  function toggle() {
    if (dispatch) {
      const branches = folded.get(dispatch) ?? new Map<string, string>();
      if (collapsed) branches.delete(row.key);
      else branches.set(row.key, turn.id);
      folded.set(dispatch, branches);
    }
    setCollapsed(!collapsed);
  }
  // Keep the click target stationary while siblings finish in a different order.
  const agents = turn.subagents
    ?.slice()
    .sort((a, b) => byId.compare(a.id, b.id));
  if (!agents?.length) return null;
  const toggleLabel = list(collapsed ? "expandAgents" : "collapseAgents", {
    title: item.title,
    total: agents.length,
  });
  return (
    <>
      <button
        type="button"
        aria-controls={listId}
        aria-expanded={!collapsed}
        aria-label={toggleLabel}
        title={toggleLabel}
        className="absolute top-6.5 right-11 flex h-6 w-14 items-center justify-end gap-1 rounded-md px-1 text-xs tabular-nums text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:bottom-0 pointer-coarse:before:h-11 md:pointer-fine:right-8"
        onClick={toggle}
      >
        <GitFork className="size-3.5" aria-hidden="true" />
        {agents.length}
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-3 motion-safe:transition-transform motion-safe:duration-150",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      <ul
        id={listId}
        hidden={collapsed}
        aria-label={t("agents.title")}
        className="ml-4 pb-1"
      >
        {agents.map((agent, index) => {
          const current =
            selected?.nodeId === nodeId &&
            selected.id === item.id &&
            selected.subagent?.turnId === turn.id &&
            selected.subagent.id === agent.id;
          const name = labels.name(agent, index);
          const status = labels.status(agent.status, online);
          const preview =
            agent.status === "running" && online && agent.step
              ? labels.step(agent.step)
              : agent.status === "completed"
                ? undefined
                : status;
          return (
            <li
              key={agent.id}
              className="relative min-w-0 pl-3 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-foreground/15 last:before:hidden after:absolute after:top-0 after:left-0 after:h-1/2 after:w-2.5 after:rounded-bl-md after:border-b after:border-foreground/15 last:after:border-l"
            >
              <Button
                type="button"
                variant="ghost"
                aria-current={current ? "true" : undefined}
                title={agent.task ?? name}
                className={cn(
                  "h-auto min-h-11 w-full justify-start gap-2 rounded-md px-2 py-1 text-left text-xs font-normal transition-colors md:pointer-fine:min-h-7",
                  current ? "bg-accent hover:bg-accent" : "hover:bg-accent/65",
                )}
                onClick={() =>
                  select({
                    nodeId,
                    id: item.id,
                    subagent: { turnId: turn.id, id: agent.id },
                  })
                }
              >
                <span
                  dir="auto"
                  className={cn(
                    "min-w-0 truncate",
                    preview && "max-w-1/2 shrink-0",
                  )}
                >
                  {name}
                </span>
                {preview && (
                  <span
                    dir="auto"
                    className="min-w-0 truncate text-muted-foreground"
                  >
                    {preview}
                  </span>
                )}
                {preview !== status && (
                  <span className="sr-only">{status}</span>
                )}
                <AgentMark
                  status={agent.status}
                  online={online}
                  className="ml-auto text-muted-foreground"
                />
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
