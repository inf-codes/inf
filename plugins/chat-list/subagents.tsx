import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  ChevronDown,
  Clock,
  GitFork,
  LoaderCircle,
  X,
} from "@inf.codes/ui/components/icons";
import type { Selection } from "@inf.codes/ui-runtime";
import { useId, useState } from "react";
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
      <Button
        type="button"
        aria-controls={listId}
        variant="ghost"
        aria-expanded={!collapsed}
        aria-label={label}
        title={label}
        className="ms-2 flex h-10 max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-md px-2 text-xs font-normal tabular-nums text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-transparent aria-expanded:text-muted-foreground md:pointer-fine:h-7"
        onClick={toggle}
      >
        <GitFork className="size-3.5" />
        <span className="truncate">Subagents</span>
        {agents.length}
        <ChevronDown
          className={
            collapsed
              ? "size-3 -rotate-90 motion-safe:transition-transform"
              : "size-3 motion-safe:transition-transform"
          }
        />
      </Button>
      <ul
        id={listId}
        hidden={collapsed}
        aria-label="Subagents"
        className="m-0 ml-4 list-none p-0 pb-1"
      >
        {agents.map((agent, index) => {
          const name =
            agent.name || agent.task || ["Agent", index + 1].join(" ");
          const status = row.source.offline ? "Offline" : agent.status;
          const Mark =
            status === "completed"
              ? Check
              : status === "running"
                ? LoaderCircle
                : status === "failed"
                  ? X
                  : Clock;
          return (
            <li
              key={agent.id}
              className="relative min-w-0 pl-3 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-foreground/15 last:before:hidden after:absolute after:top-0 after:left-0 after:h-1/2 after:w-2.5 after:rounded-bl-md after:border-b after:border-foreground/15 last:after:border-l"
            >
              <Button
                type="button"
                variant="ghost"
                title={agent.task ?? name}
                disabled={row.source.offline}
                className="h-auto min-h-11 w-full justify-start gap-2 rounded-md px-2 py-1 text-left text-xs font-normal transition-colors hover:bg-accent/65 md:pointer-fine:min-h-7"
                onClick={() => void select(agent.id)}
              >
                <span
                  dir="auto"
                  className={
                    status === "completed"
                      ? "min-w-0 truncate"
                      : "min-w-0 max-w-1/2 shrink-0 truncate"
                  }
                >
                  {name}
                </span>
                <span
                  className={
                    status === "completed"
                      ? "sr-only"
                      : "min-w-0 truncate text-muted-foreground"
                  }
                >
                  {status}
                </span>
                <Mark
                  className={
                    status === "running"
                      ? "ml-auto size-3.5 animate-spin text-muted-foreground"
                      : "ml-auto size-3.5 text-muted-foreground"
                  }
                />
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
