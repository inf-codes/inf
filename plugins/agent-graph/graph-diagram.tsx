import {
  active,
  deliveryLabel,
  type NamedChat,
  type Status,
} from "@inf.codes/plugin-inf-control/overview";
import { Button } from "@inf.codes/ui/components/button";
import {
  Archive,
  ArrowRight,
  ArrowUpDown,
  Bot,
  Clock,
  GitFork,
  TriangleAlert,
} from "@inf.codes/ui/components/icons";
import { useI18n } from "@inf.codes/ui-runtime";
import { useState } from "react";
import { GraphHistory } from "./graph-history";
import type { Chain, Edge } from "./model";

export type Part =
  { kind: "owner" } | { kind: "worker" | "edge"; worker: string };
export type GraphProps = {
  chain: Chain;
  edges: Edge[];
  focus?: string;
  chats: Map<string, NamedChat>;
  openChat(id: string): void;
};

function Node({
  chat,
  status,
  coordinator = false,
  choose,
  highlight,
}: {
  chat?: NamedChat;
  status: Status | null;
  coordinator?: boolean;
  choose: () => void;
  highlight?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const Icon = coordinator ? GitFork : Bot;
  const problem = status === "failed" || status === "interrupted";
  return (
    <Button
      variant="outline"
      aria-haspopup="dialog"
      className="graph-node"
      aria-current={highlight || undefined}
      data-current={highlight || undefined}
      disabled={!chat}
      onClick={choose}
      title={chat?.label}
    >
      <span className="graph-role">
        <Icon aria-hidden="true" className="size-4" />
        {coordinator ? tr("Coordinator") : tr("Worker")}
      </span>
      <bdi className="graph-chat-name">
        {chat?.label ?? tr("Chat unavailable")}
      </bdi>
      <span
        className="graph-status"
        data-live={active(status) || undefined}
        data-problem={problem || undefined}
      >
        {problem ? (
          <TriangleAlert
            className="size-4 text-red-900 dark:text-red-300"
            aria-hidden="true"
          />
        ) : status === "pending" ? (
          <Clock
            className="size-4 text-sky-900 dark:text-sky-300"
            aria-hidden="true"
          />
        ) : (
          <span
            aria-hidden="true"
            className={
              status === "admitted"
                ? "graph-dot text-sky-900 dark:text-sky-300"
                : "graph-dot"
            }
          />
        )}
        {deliveryLabel(status, coordinator)}
      </span>
      {chat?.archived && (
        <span className="graph-role">
          <Archive aria-hidden="true" />
          {tr("Archived")}
        </span>
      )}
    </Button>
  );
}

export function GraphDiagram(props: GraphProps) {
  const { t: tr } = useI18n("ui");
  const { chain, edges, chats, focus } = props;
  const [part, inspect] = useState<Part>();
  const coordinator = chats.get(chain.owner);
  const status = (state: Status | null) =>
    chain.closed && active(state) ? "stopped" : state;
  return (
    <>
      <section
        aria-label={tr("Assignment graph")}
        className="graph-tree"
        data-branches={edges.length}
      >
        <div className="graph-root">
          <Node
            coordinator
            chat={coordinator}
            status={status(chain.received)}
            choose={() => inspect({ kind: "owner" })}
          />
        </div>
        <div className="graph-branches">
          {edges.map(({ worker, sent, reply }) => {
            const chat = chats.get(worker);
            const label = reply
              ? `Messages between ${coordinator?.label} and ${chat?.label}`
              : `From ${coordinator?.label} to ${chat?.label}`;
            const Arrow = reply ? ArrowUpDown : ArrowRight;
            const focused = focus === worker;
            return (
              <div key={worker} className="graph-branch">
                <button
                  type="button"
                  className="graph-edge"
                  aria-label={label}
                  title={label}
                  aria-haspopup="dialog"
                  disabled={!chat || !coordinator}
                  data-return={!!reply}
                  data-current={focused || undefined}
                  onClick={() => inspect({ kind: "edge", worker })}
                >
                  <span>
                    <Arrow className="size-[18px]" aria-hidden="true" />
                  </span>
                </button>
                <Node
                  chat={chat}
                  status={status(sent)}
                  highlight={focused}
                  choose={() => inspect({ kind: "worker", worker })}
                />
              </div>
            );
          })}
        </div>
      </section>
      {part &&
        coordinator &&
        (part.kind === "owner" || chats.has(part.worker)) && (
          <GraphHistory
            {...props}
            part={part}
            close={() => inspect(undefined)}
          />
        )}
    </>
  );
}
