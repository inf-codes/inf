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
import { useRef, useState } from "react";
import type { Source } from "./directory";

interface WindowLimit {
  name: string;
  usedPercent: number;
  resetsAt?: number;
  windowDurationMins?: number;
}

export function Limits({ sources }: { sources: Source[] }) {
  const { local } = useCore();
  const [open, show] = useState(false);
  const [selected, select] = useState("");
  const [status, setStatus] = useState("");
  const [limits, display] = useState<WindowLimit[]>([]);
  const attempt = useRef(0);
  async function read(node: string) {
    const request = ++attempt.current;
    const source = sources.find((item) => item.index.identity.nodeId === node);
    select(node);
    display([]);
    const codex = source?.index.codex;
    if (!source || source.offline) {
      setStatus("Computer offline");
      return;
    }
    if (!codex || codex.enabled === false) {
      setStatus("No enabled providers support usage reports.");
      return;
    }
    if (codex.configured !== true) {
      setStatus("Set up Codex on the selected computer to see limits.");
      return;
    }
    setStatus("Loading…");
    try {
      const params = {
        plugin: "inf.provider-codex",
        method: "limits",
        params: {},
      };
      type Report = { windows: WindowLimit[] };
      const { windows } =
        source.peer === null
          ? await local<Report>("plugin.call", params)
          : await local<Report>("network.call", {
              peer: source.peer,
              method: "plugin.call",
              params,
            });
      if (request !== attempt.current) return;
      display(windows);
      setStatus(windows.length ? "" : "No usage limits reported.");
    } catch {
      if (request === attempt.current)
        setStatus(
          "Usage unavailable. Sign in to Codex or update the app server, then try again.",
        );
    }
  }
  const current = sources.find(
    (item) => item.index.identity.nodeId === selected,
  );
  const available =
    !current?.offline &&
    current?.index.codex?.enabled !== false &&
    current?.index.codex?.configured === true;
  const loading = status === "Loading…";
  const Icon = loading ? LoaderCircle : RotateCw;
  return (
    <div
      data-chat-list-actions=""
      className="grid min-w-0 shrink-0 snap-y snap-mandatory items-center gap-x-1 overflow-y-auto overscroll-contain border-t border-border px-2.5"
    >
      <Popover
        open={open}
        onOpenChange={(value) => {
          show(value);
          if (value && sources.length)
            void read(sources[0].index.identity.nodeId);
          else attempt.current++;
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
          <TooltipContent side="top" sideOffset={7}>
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
                icon: <Monitor />,
              }))}
              onValueChange={(value) => void read(value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 pointer-coarse:size-10"
              aria-label="Refresh limits"
              title="Refresh limits"
              disabled={loading || !available}
              onClick={() => void read(selected)}
            >
              <Icon
                aria-hidden="true"
                className={loading ? "motion-safe:animate-spin" : ""}
              />
            </Button>
          </div>
          {available ? (
            <ul
              key={selected}
              className="min-h-0 divide-y overflow-y-auto overscroll-contain px-4"
              aria-busy={loading}
            >
              <li className="space-y-2.5 py-3.5 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-2 font-medium">
                  {providerMark("inf.provider-codex")}Codex
                </div>
                {status ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    {status}
                  </p>
                ) : (
                  <Usage windows={limits} />
                )}
              </li>
            </ul>
          ) : (
            <p
              role="status"
              className="ui-empty px-4 py-3.5 text-xs text-muted-foreground"
            >
              {status || "Computer offline"}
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
    <ul className="ui-reveal space-y-3 text-(length:--text-ui)">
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
