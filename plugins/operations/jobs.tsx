import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { errorMessage, type PageProps, useCore } from "@inf.codes/ui-runtime";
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
type Execute = (method: string, params: object) => Promise<boolean>;

const key = (entry: Job) => `${entry.plugin}/${entry.job}`;
const operation = () =>
  crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
const timestamp = (value: number) =>
  new Date(value).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

function inFiveMinutes() {
  const time = new Date(Date.now() + 300000);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function ScheduleForm({
  entry,
  execute,
  busy,
}: {
  entry: Schedule;
  execute: Execute;
  busy: boolean;
}) {
  const { plugin, job, schedule, paused, nextAt } = entry;
  const [due, setDue] = useState(inFiveMinutes);
  const [json, setJson] = useState("{}");
  const [failure, setFailure] = useState("");
  const request = useRef<{ key: string; id: string }>(undefined);
  async function submit(now: boolean) {
    let params: unknown;
    try {
      params = JSON.parse(json);
    } catch {
      setFailure("Enter a JSON object.");
      return;
    }
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      setFailure("Enter a JSON object.");
      return;
    }
    const dueAt = new Date(due).valueOf();
    if (!now && !Number.isFinite(dueAt)) {
      setFailure("Choose a date and time.");
      return;
    }
    const input = { plugin, job, params, dueAt: now ? undefined : dueAt };
    const identity = JSON.stringify(input);
    if (request.current?.key !== identity) {
      if (!now && dueAt <= Date.now()) {
        setFailure("Choose a future time or use Run now.");
        return;
      }
      request.current = { key: identity, id: operation() };
    }
    setFailure("");
    if (
      await execute(now ? "jobs.run" : "jobs.enqueue", {
        ...input,
        operationId: request.current.id,
      })
    ) {
      request.current = undefined;
      setDue(inFiveMinutes());
      setJson("{}");
    }
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      <div className="flex items-center justify-between gap-2 rounded-lg bg-nav p-3 text-[12px]">
        <div>
          <p>
            {schedule.cron
              ? `Cron · ${schedule.cron} UTC`
              : schedule.intervalSeconds
                ? `Every ${schedule.intervalSeconds} seconds`
                : "Manual runs only"}
          </p>
          <p className="mt-1 text-dim">
            {paused
              ? "Schedule paused"
              : nextAt
                ? `Next · ${timestamp(nextAt)}`
                : "No scheduled runs"}
          </p>
        </div>
        {(schedule.cron || schedule.intervalSeconds) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              execute("jobs.pause", { plugin, job, paused: !paused })
            }
          >
            {paused ? "Resume" : "Pause"}
          </Button>
        )}
      </div>
      <Label className="flex-col items-stretch gap-1">
        Run at · local time
        <Input
          type="datetime-local"
          value={due}
          onChange={(e) => setDue(e.target.value)}
        />
      </Label>
      <Label className="flex-col items-stretch gap-1">
        Parameters (JSON)
        <Textarea
          className="resize-y font-mono"
          rows={2}
          spellCheck={false}
          value={json}
          onChange={(e) => setJson(e.target.value)}
        />
      </Label>
      <p className="text-[12px] text-dim">
        Parameters are saved with the run. Keep secret values out of this field.
      </p>
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={busy}>
          Queue job
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => submit(true)}
        >
          Run now
        </Button>
      </div>
      {failure && (
        <p role="alert" className="text-danger">
          {failure}
        </p>
      )}
    </form>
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
          {run.job} · {timestamp(run.dueAt)}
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
          Destination · {run.transferPeer}
          {retry ? " · confirmation pending" : ""}
        </p>
      )}
      {run.error && <p className="wrap-anywhere text-danger">{run.error}</p>}
      {(queued || retry) && (
        <div className="flex flex-wrap items-center gap-2">
          {queued && run.kind === "once" && targets.length > 0 && (
            <NativeSelect
              aria-label="Transfer to"
              className="max-w-[155px]"
              value={target}
              onChange={(event) => {
                setTarget(event.target.value);
                transferId.current = undefined;
              }}
            >
              <NativeSelectOption value="">Transfer to…</NativeSelectOption>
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
              {retry ? "Retry transfer" : "Transfer"}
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
              Cancel
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

export function Jobs({ active }: PageProps) {
  const { call, state, selected } = useCore();
  const network = useNetwork(active);
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [choice, choose] = useState("");
  const cursor = state?.cursor;
  useEffect(() => {
    if (!active || cursor === undefined) return;
    let cancelled = false;
    call<Overview>("jobs.list", {}).then(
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
  }, [active, call, cursor, refresh]);

  const execute: Execute = async (method, params) => {
    if (busy) return false;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await call<{ id?: string; peer?: string }>(method, {
        ...params,
      });
      if (method === "jobs.transfer")
        setNotice(`Transferred to ${result.peer}.`);
      else if (method === "jobs.enqueue") setNotice("Job queued.");
      return true;
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    } finally {
      setBusy(false);
      setRefresh((n) => n + 1);
    }
  };

  const schedule =
    overview?.schedules.find((s) => key(s) === choice) ??
    overview?.schedules[0];
  const runs =
    overview?.runs.filter((run) => !schedule || key(run) === key(schedule)) ??
    [];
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
    <section className="space-y-3">
      <header className="flex items-center justify-between gap-2">
        <h3 className="m-0 truncate text-[15px] font-[550]">
          Jobs · {selected ?? "This computer"}
        </h3>
        <Button
          variant="ghost"
          type="button"
          className="text-[12px] text-brand"
          disabled={busy}
          onClick={() => {
            setError("");
            setRefresh((n) => n + 1);
          }}
        >
          Refresh
        </Button>
      </header>
      {schedule && (
        <>
          <Label className="flex-col items-stretch gap-1">
            Worker
            <NativeSelect
              className="w-full"
              value={key(schedule)}
              onChange={(event) => {
                choose(event.target.value);
                setError("");
                setNotice("");
              }}
            >
              {overview?.schedules.map((item) => (
                <NativeSelectOption key={key(item)} value={key(item)}>
                  {item.plugin} · {item.job}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          <ScheduleForm
            key={key(schedule)}
            entry={schedule}
            execute={execute}
            busy={busy}
          />
        </>
      )}
      {overview && !schedule && (
        <p className="text-dim">No workers registered on this node.</p>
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
      <h4 className="m-0 pt-2 text-[13px] font-[550]">Recent runs</h4>
      <div>
        {runs.length ? (
          runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              targets={targets}
              busy={busy}
              execute={execute}
            />
          ))
        ) : (
          <p className="text-dim">No runs yet</p>
        )}
      </div>
    </section>
  );
}
