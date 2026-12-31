import { Button } from "@inf.codes/ui/components/button";
import {
  ChartPie,
  LoaderCircle,
  Monitor,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import type { Source } from "./directory";

interface WindowLimit {
  name: string;
  usedPercent: number;
  resetsAt?: number;
  windowDurationMins?: number;
}

function useReport(source: Source | undefined, id: string, revision: number) {
  const { local } = useCore();
  const provider = source?.index.providers.get(id);
  const peer = provider?.ready && !source?.offline ? source?.peer : undefined;
  const [report, display] = useState<{
    peer: string | null;
    revision: number;
    windows: WindowLimit[] | null;
  }>();
  useEffect(() => {
    if (peer === undefined) return;
    let active = true;
    async function read(peer: string | null) {
      const params = { plugin: id, method: "limits", params: {} };
      type Report = { windows: WindowLimit[] };
      try {
        const { windows } =
          peer === null
            ? await local<Report>("plugin.call", params)
            : await local<Report>("network.call", {
                peer,
                method: "plugin.call",
                params,
              });
        if (active)
          display({
            peer,
            revision,
            windows: Array.isArray(windows) ? windows : null,
          });
      } catch {
        if (active) display({ peer, revision, windows: null });
      }
    }
    void read(peer);
    return () => {
      active = false;
    };
  }, [local, id, peer, revision]);
  if (peer === undefined || !provider) return;
  const windows =
    report?.peer === peer && report.revision === revision
      ? report.windows
      : undefined;
  return { id, name: provider.name, windows };
}

export function Limits({ sources }: { sources: Source[] }) {
  const [open, show] = useState(false);
  const [selected, select] = useState("");
  const [revision, refresh] = useState(0);
  const current = open
    ? sources.find((item) => item.index.identity.nodeId === selected)
    : undefined;
  const reports = [
    useReport(current, "inf.provider-codex", revision),
    useReport(current, "inf.provider-antigravity", revision),
  ].filter((report) => report !== undefined);
  const loading = reports.some(({ windows }) => windows === undefined);
  const Icon = loading ? LoaderCircle : RotateCw;
  return (
    <div
      data-chat-list-actions=""
      className="grid min-w-0 shrink-0 snap-y snap-mandatory items-center gap-x-1 overflow-y-auto overscroll-contain border-t px-2.5"
    >
      <Popover
        open={open}
        onOpenChange={(value) => {
          show(value);
          if (value && sources.length) {
            select(sources[0].index.identity.nodeId);
            refresh((n) => n + 1);
          }
        }}
      >
        <Tooltip disabled={open} disableHoverablePopup>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    aria-label="Limits"
                    variant="ghost"
                    size="icon"
                    className="size-(--action-size) snap-start text-muted-foreground"
                  />
                }
              />
            }
          >
            <ChartPie className="size-[var(--sidebar-icon-size,20px)]" />
          </TooltipTrigger>
          <TooltipContent role="tooltip" side="top" sideOffset={7}>
            Limits
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          aria-label="Provider limits"
          side="top"
          align="start"
          sideOffset={8}
          className="w-[min(21rem,calc(100vw-1rem),var(--available-width))] max-h-[min(76dvh,var(--available-height))] gap-0 overflow-y-auto overscroll-contain p-0"
        >
          <div className="flex shrink-0 items-center gap-1.5 border-b p-2.5">
            <SelectField
              aria-label="Server"
              className="h-9 min-w-0 flex-1 pointer-coarse:h-10"
              value={selected}
              items={sources.map((item) => ({
                label: item.name,
                value: item.index.identity.nodeId,
                icon: <Monitor aria-hidden="true" />,
              }))}
              onValueChange={select}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 pointer-coarse:size-10"
              aria-label="Refresh limits"
              title="Refresh limits"
              disabled={loading || !reports.length}
              onClick={() => refresh((n) => n + 1)}
            >
              <Icon
                aria-hidden="true"
                className={loading ? "motion-safe:animate-spin" : ""}
              />
            </Button>
          </div>
          {reports.length ? (
            <ul
              key={selected}
              className="m-0 min-h-0 list-none divide-y overflow-y-auto overscroll-contain px-4 py-0"
            >
              {reports.map(({ id, name, windows }) => (
                <li
                  key={id}
                  aria-busy={windows === undefined}
                  className="space-y-2.5 py-3.5 [overflow-wrap:anywhere]"
                >
                  <div className="flex items-center gap-2 font-medium">
                    {providerMark(id)}
                    {name}
                  </div>
                  {windows?.length ? (
                    <Usage windows={windows} />
                  ) : (
                    <p role="status" className="text-xs text-muted-foreground">
                      {windows === undefined
                        ? "Loading…"
                        : windows === null
                          ? `Usage unavailable. Sign in to ${name} and try again.`
                          : "No usage limits reported."}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="ui-empty">
              {!current || current.offline
                ? "Computer offline"
                : "No configured providers support usage reports."}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Usage({ windows }: { windows: WindowLimit[] }) {
  const percent = new Intl.NumberFormat(undefined, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const time = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <ul className="ui-reveal m-0 list-none space-y-3 p-0 text-(length:--text-ui)">
      {windows.map(({ name: label, usedPercent, resetsAt }, index) => (
        <li
          className="space-y-1"
          key={JSON.stringify([label, resetsAt, index])}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{label}</span>
            <span className="shrink-0 font-medium tabular-nums">
              {percent.format(usedPercent / 100)}
            </span>
          </div>
          <progress
            className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted accent-foreground [&::-moz-progress-bar]:bg-foreground [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-foreground"
            aria-label={label}
            aria-valuetext={`${percent.format(usedPercent / 100)} used`}
            max={100}
            value={Math.max(0, Math.min(100, usedPercent))}
          />
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {resetsAt !== undefined && (
              <span>Resets {time.format(resetsAt * 1000)}</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
