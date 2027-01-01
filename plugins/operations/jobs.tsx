import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  Clock,
  MessageSquare,
  RefreshCw,
} from "@inf.codes/ui/components/icons";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  errorMessage,
  type PageProps,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { useNetwork } from "./shared";

interface Job {
  plugin: string;
  job: string;
}
interface Schedule extends Job {
  schedule: { cron?: string; intervalSeconds?: number };
  paused: boolean;
  nextAt: number | null;
}
interface Run extends Job {
  id: string;
  kind: string;
  dueAt: number;
  status: string;
  error?: string;
  transferId?: string;
  transferPeer?: string;
  acknowledged?: boolean;
}
interface Overview {
  schedules: Schedule[];
  runs: Run[];
}
type Execute = (
  method: "jobs.pause" | "jobs.cancel" | "jobs.transfer",
  params: object,
) => Promise<void>;

const key = (entry: Job) => `${entry.plugin}/${entry.job}`;
const operation = () =>
  crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
const timestamp = (value: number, locale: string) =>
  new Date(value).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });

// Only expose management for existing work. Plugin-owned wake-ups depend
// on local state and must never be rescheduled or moved by the viewer.
const labels: Record<string, string> = {
  "inf.automation/report": "Chat activity report",
  "inf.inf-control/reconcile": "Agent messages",
  "inf.provider-codex/assist": "Chat suggestions",
  "inf.push-notifications/deliver": "Push notifications",
};
const name = (job: Job) =>
  labels[key(job)] ?? job.job.replace(/[-_]+/g, " ") + " · " + job.plugin;
const internal = (job: Job) =>
  key(job) !== "inf.automation/report" && !!labels[key(job)];

function recurrence({ cron, intervalSeconds }: Schedule["schedule"]) {
  if (cron === "0 9 * * 1-5") return "Weekdays at 09:00 UTC";
  if (!intervalSeconds) return "Recurring";
  const unit =
    intervalSeconds % 3600 === 0
      ? "hour"
      : intervalSeconds % 60 === 0
        ? "minute"
        : "second";
  const n =
    intervalSeconds / (unit === "hour" ? 3600 : unit === "minute" ? 60 : 1);
  return n === 1 ? "Every " + unit : "Every " + n + " " + unit + "s";
}

function ScheduleRow({
  entry,
  busy,
  execute,
}: {
  entry: Schedule;
  busy: boolean;
  execute: Execute;
}) {
  const { t: tr, locale } = useI18n("ui");
  const { plugin, job, paused, nextAt, schedule } = entry;
  return (
    <li className="job-schedule">
      <Clock className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <h4 className="wrap-anywhere font-medium">{name(entry)}</h4>
        <span className="text-muted-foreground text-xs">
          {recurrence(schedule)}
        </span>
      </div>
      <span className="job-next text-muted-foreground">
        {paused
          ? tr("Schedule paused")
          : nextAt
            ? tr("Next run · {time}", { time: timestamp(nextAt, locale) })
            : tr("No upcoming runs")}
      </span>
      {(!internal(entry) || paused) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            execute("jobs.pause", { plugin, job, paused: !paused })
          }
        >
          {paused ? tr("Resume") : tr("Pause")}
        </Button>
      )}
    </li>
  );
}

function RunRow({
  run,
  targets,
  busy,
  execute,
}: {
  run: Run;
  targets: string[];
  busy: boolean;
  execute: Execute;
}) {
  const { t: tr, locale } = useI18n("ui");
  const [target, setTarget] = useState("");
  const transferId = useRef<string>(undefined);
  const destination = run.transferPeer ?? target;
  const retry = !!run.transferId && !run.acknowledged;
  const queued = run.status === "queued";
  async function transfer() {
    transferId.current ??= operation();
    await execute("jobs.transfer", {
      id: run.id,
      transferId: run.transferId ?? transferId.current,
      peer: destination,
    });
  }
  return (
    <article className="space-y-2 border-t border-line py-3 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="wrap-anywhere font-[550]">
          {name(run)} · {timestamp(run.dueAt, locale)}
        </span>
        <Badge
          variant="outline"
          className="capitalize text-muted-foreground data-[status=completed]:text-brand data-[status=failed]:text-danger"
          data-status={run.status}
        >
          {run.status}
        </Badge>
      </div>
      {run.transferPeer && (
        <p className="wrap-anywhere text-dim">
          {tr("Destination ·")} {run.transferPeer}
          {retry ? " " + tr("· confirmation pending") : ""}
        </p>
      )}
      {run.error && <p className="wrap-anywhere text-danger">{run.error}</p>}
      {!internal(run) && (queued || retry) && (
        <div className="flex flex-wrap items-center gap-2">
          {queued && run.kind === "once" && targets.length > 0 && (
            <NativeSelect
              aria-label={tr("Transfer to")}
              className="max-w-[155px]"
              value={target}
              onChange={(event) => {
                setTarget(event.target.value);
                transferId.current = undefined;
              }}
            >
              <NativeSelectOption value="">
                {tr("Transfer to…")}
              </NativeSelectOption>
              {targets.map((peer) => (
                <NativeSelectOption key={peer}>{peer}</NativeSelectOption>
              ))}
            </NativeSelect>
          )}
          {(retry || (queued && run.kind === "once" && targets.length > 0)) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !targets.includes(destination)}
              onClick={transfer}
            >
              {retry ? tr("Retry transfer") : tr("Transfer")}
            </Button>
          )}
          {queued && (
            <Button
              type="button"
              disabled={busy}
              variant="destructive"
              size="sm"
              onClick={() =>
                execute("jobs.cancel", { id: run.id, plugin: run.plugin })
              }
            >
              {tr("Cancel")}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

type JobProps = Pick<PageProps, "active"> & { askInChat?: () => void };
export function Jobs({ active, askInChat }: JobProps) {
  const { state, selected } = useCore();
  return (
    <JobMonitor
      key={JSON.stringify([
        selected,
        state?.identity.networkId,
        state?.identity.nodeId,
      ])}
      active={active}
      askInChat={askInChat}
    />
  );
}

function JobMonitor({ active, askInChat }: JobProps) {
  const { t: tr } = useI18n("ui");
  const { call, query, state, selected } = useCore();
  const workbench = useArea("workbench.pages/v1");
  const network = useNetwork(active);
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const cursor = state?.cursor;
  useEffect(() => {
    if (!active || cursor === undefined) return;
    let cancelled = false;
    query<Overview>("jobs.list", {}).then(
      (value) => {
        if (!cancelled) {
          const visible = (job: Job) => key(job) !== "inf.automation/tick";
          setOverview({
            schedules: value.schedules.filter(visible),
            runs: value.runs.filter(visible),
          });
        }
      },
      (reason) => {
        if (!cancelled) setError(errorMessage(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [active, query, cursor, refresh]);

  const execute: Execute = async (method, params) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await call<{ id?: string; peer?: string }>(method, {
        ...params,
      });
      if (method === "jobs.transfer")
        setNotice(`Transferred to ${result.peer}.`);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
      setRefresh((n) => n + 1);
    }
  };

  const schedules =
    overview?.schedules.filter(
      ({ schedule }) => schedule.cron || schedule.intervalSeconds,
    ) ?? [];
  const runs = overview?.runs ?? [];
  const targets =
    network?.peers
      .filter(
        (peer) =>
          peer.role === "node" && peer.online && peer.deviceId !== selected,
      )
      .map((peer) => peer.deviceId) ?? [];
  if (selected && network?.deviceId && !network.mobile)
    targets.unshift(network.deviceId);
  return (
    <section aria-label={tr("Background jobs")} className="job-monitor">
      <header className="job-intro">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-sm">
            {tr("Schedule with an agent")}
          </h2>
          <p className="text-muted-foreground">
            {tr(
              "Describe what to do and when in chat. Review the agent’s plan before it runs.",
            )}
          </p>
        </div>
        <Button size="sm" onClick={askInChat ?? workbench.clear}>
          <MessageSquare />
          {tr("Ask in chat")}
        </Button>
      </header>
      <div className="job-heading">
        <h3 className="font-semibold">{tr("Background jobs")}</h3>
        <span className="min-w-0 truncate text-muted-foreground">
          {selected ?? tr("This computer")}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label={tr("Refresh jobs")}
          disabled={busy}
          onClick={() => {
            setError("");
            setRefresh((n) => n + 1);
          }}
        >
          <RefreshCw />
        </Button>
      </div>
      {schedules.length > 0 ? (
        <ul>
          {schedules.map((entry) => (
            <ScheduleRow
              key={key(entry)}
              entry={entry}
              busy={busy}
              execute={execute}
            />
          ))}
        </ul>
      ) : overview ? (
        <p className="text-muted-foreground">
          {tr("No recurring background jobs.")}
        </p>
      ) : (
        !error && <p role="status">{tr("Loading jobs…")}</p>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-brand">
          {notice}
        </p>
      )}
      <h3 className="job-heading font-semibold">{tr("Recent runs")}</h3>
      <div className="job-history">
        {runs.length
          ? runs.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                targets={targets}
                busy={busy}
                execute={execute}
              />
            ))
          : overview && (
              <p className="text-muted-foreground">{tr("No runs yet")}</p>
            )}
      </div>
    </section>
  );
}
