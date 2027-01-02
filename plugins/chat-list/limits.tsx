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
import { useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Source } from "./directory";

interface WindowLimit {
  name: string;
  usedPercent: number;
  resetsAt?: number;
  windowDurationMins?: number;
}

type Request = { manual: boolean };

function useReport(source: Source | undefined, id: string, request: Request) {
  const { local, metadata, error, selected } = useCore();
  const provider = source?.index.providers.get(id);
  const scope =
    source && provider
      ? metadata.key(source.index.identity, provider, "limits")
      : undefined;
  const peer = source?.peer;
  const key =
    provider?.ready && !source?.offline && !(peer === selected && error)
      ? scope
      : undefined;
  const disconnected = provider?.configured === false;
  const snapshot = () => (key ? metadata.peek<WindowLimit[]>(key) : undefined);
  const windows = useSyncExternalStore(metadata.subscribe, snapshot, snapshot);
  const [status, display] = useState<{
    key: string;
    pending: boolean;
    failed: boolean;
  }>();
  const handled = useRef(request);

  useEffect(() => {
    if (scope && disconnected) metadata.invalidate(scope);
    if (!key || peer === undefined) return;
    let active = true;
    const params = { plugin: id, method: "limits", params: {} };
    async function read() {
      type Report = { windows: WindowLimit[] };
      const result =
        peer === null
          ? await local<Report>("plugin.call", params)
          : await local<Report>("network.call", {
              peer,
              method: "plugin.call",
              params,
            });
      if (!Array.isArray(result?.windows)) throw Error("Invalid usage report");
      return result.windows;
    }
    const load = () => {
      queueMicrotask(() => {
        if (!active || document.hidden) return;
        const force = request.manual && handled.current !== request;
        handled.current = request;
        display({ key, pending: true, failed: false });
        void metadata.load(key, read, force).then(
          () => {
            if (active) display({ key, pending: false, failed: false });
          },
          () => {
            if (active) display({ key, pending: false, failed: true });
          },
        );
      });
    };
    load();
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", load);
    };
  }, [scope, disconnected, metadata, key, peer, local, id, request]);
  if (!key || !provider) return;
  const current = status?.key === key ? status : undefined;
  return {
    id,
    name: provider.name,
    windows,
    loading: current?.pending ?? !windows,
    failed: current?.failed,
  };
}

export function Limits({
  sources,
  inline,
}: {
  sources: Source[];
  inline?: boolean;
}) {
  const { t: tr, locale } = useI18n("ui");
  const [open, show] = useState(false);
  const [selected, select] = useState("");
  const [request, refresh] = useState<Request>({ manual: false });
  // Warm only the current node. Other computers are queried on selection.
  const current = open
    ? sources.find((item) => item.index.identity.nodeId === selected)
    : sources[0];
  const reports = [
    useReport(current, "inf.provider-codex", request),
    useReport(current, "inf.provider-antigravity", request),
  ].filter((report) => report !== undefined);
  const loading = reports.some((report) => report.loading);
  const Icon = loading ? LoaderCircle : RotateCw;
  const percent = new Intl.NumberFormat(locale, { style: "percent" });
  // Each provider gets one mark and the remaining share of its first window.
  // Keep the provider's ordering, including when a later bucket has less left.
  const indicators = reports.map(({ id, name, windows, loading }) => {
    const used = windows?.[0]?.usedPercent;
    const value =
      used === undefined ? undefined : Math.max(0, Math.min(1, 1 - used / 100));
    return {
      id,
      name,
      low: value !== undefined && value <= 0.1,
      text: value === undefined ? (loading ? "…" : "—") : percent.format(value),
    };
  });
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
            refresh({ manual: false });
          }
        }}
      >
        {inline ? (
          <PopoverTrigger
            render={
              <Button
                type="button"
                aria-label={tr("Limits")}
                aria-description={
                  indicators
                    .map(({ name, text }) => `${name} ${text}`)
                    .join(", ") || undefined
                }
                variant="ghost"
                size="sm"
                className="gap-3 px-1.5 text-xs font-normal text-muted-foreground"
              />
            }
          >
            {indicators.length ? (
              indicators.map(({ id, low, text }) => (
                <span
                  key={id}
                  data-quota={id}
                  className="inline-flex items-center gap-1.5"
                >
                  {providerMark(id)}
                  <span className={low ? "text-danger" : "text-foreground"}>
                    {text}
                  </span>
                </span>
              ))
            ) : (
              <ChartPie className="size-3.5" />
            )}
          </PopoverTrigger>
        ) : (
          <Tooltip disabled={open} disableHoverablePopup>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      aria-label={tr("Limits")}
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
              {tr("Limits")}
            </TooltipContent>
          </Tooltip>
        )}
        <PopoverContent
          aria-label={tr("Provider limits")}
          side="top"
          align="start"
          sideOffset={8}
          className="w-[min(21rem,calc(100vw-1rem),var(--available-width))] max-h-[min(76dvh,var(--available-height))] gap-0 overflow-y-auto overscroll-contain p-0"
        >
          <div className="flex shrink-0 items-center gap-1.5 border-b p-2.5">
            <SelectField
              aria-label={tr("Server")}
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
              aria-label={tr("Refresh limits")}
              title={tr("Refresh limits")}
              disabled={loading || !reports.length}
              onClick={() => refresh({ manual: true })}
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
              {reports.map(({ id, name, windows, loading, failed }) => (
                <li
                  key={id}
                  aria-busy={loading}
                  className="space-y-2.5 py-3.5 [overflow-wrap:anywhere]"
                >
                  <div className="flex items-center gap-2 font-medium">
                    {providerMark(id)}
                    {name}
                  </div>
                  {windows?.length ? (
                    <Usage
                      windows={
                        id === "inf.provider-antigravity"
                          ? windows.slice(0, 1)
                          : windows
                      }
                    />
                  ) : null}
                  {(failed || !windows?.length) && (
                    <p role="status" className="text-xs text-muted-foreground">
                      {failed
                        ? windows?.length
                          ? tr(
                              "Couldn’t refresh {name}. Showing the last report.",
                              { name },
                            )
                          : tr(
                              "Usage unavailable. Sign in to {name} and try again.",
                              { name },
                            )
                        : windows
                          ? tr("No usage limits reported.")
                          : tr("Loading…")}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="ui-empty">
              {!current || current.offline
                ? tr("Computer offline")
                : tr("No configured providers support usage reports.")}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Usage({ windows }: { windows: WindowLimit[] }) {
  const { t: tr, locale } = useI18n("ui");
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const time = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <ul className="ui-reveal m-0 list-none space-y-3 p-0 text-(length:--text-ui)">
      {windows.map(({ name, usedPercent, resetsAt }, index) => {
        const label = name === "7d" ? tr("Weekly") : name.replace(/ · 7d$/, "");
        return (
          <li
            className="space-y-1"
            key={JSON.stringify([label, resetsAt, index])}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{label}</span>
              <span className="shrink-0 font-medium tabular-nums">
                {tr("{amount} used", {
                  amount: percent.format(usedPercent / 100),
                })}
              </span>
            </div>
            <progress
              className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted accent-foreground [&::-moz-progress-bar]:bg-foreground [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-foreground"
              aria-label={label}
              aria-valuetext={tr("{amount} used", {
                amount: percent.format(usedPercent / 100),
              })}
              max={100}
              value={Math.max(0, Math.min(100, usedPercent))}
            />
            <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {resetsAt !== undefined && (
                <span>
                  {tr("Resets")} {time.format(resetsAt * 1000)}
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
