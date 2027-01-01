export const maxSteps = 8;
export const freehand = "inf.provider-freehand";
export function endedOnce(task: Task) {
  return (
    task.plan.schedule.kind !== "cron" && task.nextAt === null && !task.active
  );
}

export type Schedule =
  | { kind: "delay"; minutes: number }
  | { kind: "once"; at: string }
  | { kind: "cron"; expression: string };

export type Plan = {
  title: string;
  steps: string[];
  schedule: Schedule;
  timezone: string;
  target: "source" | "new";
};

export type Agent = { provider: string; model?: string | null };
export type Origin = { source: string; turnId: string; agent: Agent };
export type Proposal = Origin & {
  plan: Plan;
  proof: string;
  confirmed: boolean;
};
export type Review = Proposal | (Origin & { plan: Plan; fromMessage: true });

export type Run = {
  id: string;
  chatId: string;
  step: number;
  total: number;
  timezone: string;
  status: "running" | "failed" | "cancelled" | "completed";
  error: string | null;
  startedAt: number;
};
export type Task = {
  id: string;
  version: number;
  source: string;
  projectId: string | null;
  agent: Agent;
  plan: Plan;
  paused: boolean;
  notice: string | null;
  nextAt: number | null;
  active: Run | null;
  recent: Run[];
};

export const presets = [
  ["daily", "0 9 * * *"],
  ["weekdays", "0 9 * * 1-5"],
  ["weekly", "0 9 * * 1"],
  ["hourly", "0 * * * *"],
] as const;

export function localZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function zones(current: string) {
  return Array.from(
    new Set([
      localZone(),
      "UTC",
      current,
      ...(Intl.supportedValuesOf?.("timeZone") ?? []),
    ]),
  );
}

export function dateTime(
  at: number,
  timezone: string,
  locale: string,
  compact = false,
) {
  try {
    if (compact)
      return new Intl.DateTimeFormat(locale, {
        timeZone: timezone,
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(at);
    return new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(at);
  } catch {
    return new Date(at).toISOString();
  }
}
