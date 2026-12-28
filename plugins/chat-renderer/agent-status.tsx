import { useTranslation } from "@inf.codes/i18n";
import type { Subagent, SubagentStep } from "@inf.codes/plugin-sdk/chat";
import { IconSwap } from "@inf.codes/ui/agents/icon-swap";
import {
  Check,
  CircleAlert,
  CirclePause,
  LoaderCircle,
  Stop,
  WifiOff,
} from "@inf.codes/ui/components/icons";
import { cn } from "@inf.codes/ui/lib/utils";

const marks = {
  running: LoaderCircle,
  waiting: CirclePause,
  completed: Check,
  failed: CircleAlert,
  cancelled: Stop,
  interrupted: CircleAlert,
  offline: WifiOff,
};

function displayStatus(
  status: Subagent["status"] | "offline",
  online: boolean,
) {
  return !online && (status === "running" || status === "waiting")
    ? "offline"
    : status;
}

export function AgentMark({
  status,
  online,
  className,
}: {
  status: Subagent["status"] | "offline";
  online: boolean;
  className?: string;
}) {
  const state = displayStatus(status, online);
  const Icon = marks[state];
  return (
    <IconSwap id={state} className="relative shrink-0">
      <Icon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0",
          state === "running" && "motion-safe:animate-spin",
          className,
        )}
      />
    </IconSwap>
  );
}

export function useAgentLabels() {
  const { t } = useTranslation("chat-renderer");
  return {
    name(agent: Subagent, index: number) {
      // The server sorts by activity. A numbered agent keeps its identity as it moves.
      const number = /^agent-(\d+)$/.exec(agent.id)?.[1] ?? index + 1;
      return agent.name ?? t("agents.agent", { number });
    },
    status(status: Subagent["status"], online: boolean) {
      const state = displayStatus(status, online);
      if (state === "offline") return t("notConnected");
      if (state === "waiting") return t("agents.waiting");
      return t(`status.${state}`);
    },
    step(step: SubagentStep) {
      const kind = t(`agents.step.${step.kind}`);
      if (!step.label) return kind;
      return step.kind === "progress" || step.kind === "tool"
        ? step.label
        : `${kind} · ${step.label}`;
    },
  };
}
