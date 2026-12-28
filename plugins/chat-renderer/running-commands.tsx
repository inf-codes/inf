import { useTranslation } from "@inf.codes/i18n";
import type { RunningCommand } from "@inf.codes/plugin-sdk/chat";
import {
  ChevronDown,
  LoaderCircle,
  SquareTerminal,
  WifiOff,
} from "@inf.codes/ui/components/icons";
import { useEffect, useState } from "react";
import { type ChatView, useDetails } from "./disclosure";

const threshold = 5_000;

function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}

export function RunningCommands({
  commands,
  online,
  turnId,
  view,
}: {
  commands: RunningCommand[];
  online: boolean;
  turnId: string;
  view?: ChatView;
}) {
  const { t } = useTranslation("chat-renderer");
  const { open, summary } = useDetails("running", { view, turnId });
  const [now, setNow] = useState(Date.now);
  // Only this widget ticks. A silent command needs no polling, and changing
  // chats or receiving another output delta never resets its start time.
  useEffect(() => {
    if (!online) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [online]);
  const running = commands.filter((item) => now - item.startedAt >= threshold);
  if (!running.length) return null;
  const first = running[0];
  return (
    <details
      open={open}
      className="group/commands ui-card w-full text-(length:--text-ui) text-muted-foreground"
    >
      <summary
        {...summary}
        className="flex min-h-10 cursor-pointer list-none select-none items-center gap-2 rounded-2xl px-4 outline-none hover:bg-foreground/4 focus-visible:ring-1 focus-visible:ring-ring sm:min-h-9 [&::-webkit-details-marker]:hidden"
      >
        <SquareTerminal aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/85">
          {t("longCommands")} · {running.length}
        </span>
        {online ? (
          <>
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 motion-safe:animate-spin"
            />
            <code
              className="min-w-0 flex-1 truncate text-xs group-open/commands:invisible"
              dir="auto"
            >
              {first.text}
            </code>
            <span className="tabular-nums">
              {elapsed(now - first.startedAt)}
            </span>
          </>
        ) : (
          <>
            <WifiOff aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t("notConnected")}</span>
          </>
        )}
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform group-open/commands:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <ul className="divide-y px-4 pb-1">
        {running.map((item) => (
          <li key={item.id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 text-foreground/90" dir="auto">
                {item.text}
              </code>
              {online && running.length > 1 && (
                <span className="shrink-0 tabular-nums">
                  {elapsed(now - item.startedAt)}
                </span>
              )}
            </div>
            {item.output && (
              <p className="font-mono" dir="auto">
                {item.output}
              </p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
