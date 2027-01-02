import { Button } from "@inf.codes/ui/components/button";
import { Check } from "@inf.codes/ui/components/icons";
import type { Selection } from "@inf.codes/ui-runtime";
import { useI18n } from "@inf.codes/ui-runtime";
import { useId, useState } from "react";
import { AgentIcon, ChildBadge, Status } from "./appearance";
import { agentAttention, agentStatus } from "./chat-tree";
import type { Row } from "./directory";

const order = new Intl.Collator("en", { numeric: true });
export function SubagentRows({
  row,
  openChat,
  folds,
}: {
  row: Row;
  openChat: Selection["openChat"];
  folds: Map<string, string>;
}) {
  const { t: tr } = useI18n("ui");
  const listId = useId();
  const key = JSON.stringify([row.source.index.identity.nodeId, row.chat.id]);
  const turn = row.turn;
  const [collapsed, fold] = useState(() => folds.get(key) === turn?.id);
  if (!turn?.subagents?.length) return null;
  const agents = turn.subagents
    .slice()
    .sort((a, b) => order.compare(a.id, b.id));
  const label = [
    collapsed ? "Show" : "Collapse",
    "subagents for",
    JSON.stringify(row.chat.title),
    `(${agents.length})`,
  ].join(" ");
  function toggle() {
    folds.delete(key);
    if (!collapsed && turn) {
      folds.set(key, turn.id);
      const oldest = folds.keys().next().value;
      if (folds.size > 256 && oldest) folds.delete(oldest);
    }
    fold(!collapsed);
  }
  async function select(subagentId: string) {
    const detail = { chatId: row.chat.id, turnId: row.turn?.id, subagentId };
    await openChat(row.chat.id, row.source.peer);
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        window.dispatchEvent(new CustomEvent("inf:subagent", { detail })),
      ),
    );
  }
  return (
    <>
      <ChildBadge
        agents
        label={label}
        controls={listId}
        state={agentAttention(row)}
        count={agents.length}
        expanded={!collapsed}
        toggle={toggle}
      />
      <ul
        id={listId}
        data-agent-branch=""
        hidden={collapsed}
        aria-label={tr("Subagents")}
        className="col-span-full row-start-2 m-0 ms-4 mt-1 list-none p-0"
      >
        {agents.map((agent, index) => {
          const name =
            agent.name || agent.task || ["Agent", index + 1].join(" ");
          const status = agentStatus(row, agent.status);
          return (
            <li key={agent.id} className="relative min-w-0">
              <Button
                type="button"
                variant="ghost"
                title={agent.task ?? name}
                disabled={row.source.offline}
                data-chat-child={status}
                className="flex h-auto min-h-11 w-full justify-start gap-1.5 rounded-md border-0 px-1.5 py-1 text-start text-sm font-medium text-foreground/90 hover:bg-foreground/[0.065] md:pointer-fine:min-h-7 md:pointer-fine:text-[0.8125rem]"
                onClick={() => void select(agent.id)}
              >
                <AgentIcon provider={turn.providerId} />
                <bdi dir="auto" className="min-w-0 flex-1 truncate">
                  {name}
                </bdi>
                {status === "completed" ? (
                  <Check
                    className="size-3.5 text-muted-foreground"
                    aria-label={tr("Completed")}
                  />
                ) : (
                  <Status status={status} />
                )}
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
