import { useTranslation } from "@inf.codes/i18n";
import type { WindowUsage } from "../providers/diagnostics";

export function Limits({ windows }: { windows: WindowUsage[] }) {
  const { t, i18n } = useTranslation("provider-limits");
  if (!windows.length) return <p>{t("noWindows")}</p>;
  const usd = new Intl.NumberFormat(i18n.language, {
    style: "currency",
    currency: "USD",
  });
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const time = new Intl.DateTimeFormat(i18n.language, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <ul className="ui-reveal space-y-3 text-(length:--text-ui)">
      {windows.map(({ label, usedPercent, resetsAt, cost }, index) => (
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
            aria-valuetext={t("used", {
              percent: percent.format(usedPercent / 100),
            })}
            max={100}
            value={Math.max(0, Math.min(100, usedPercent))}
          />
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {resetsAt !== undefined && (
              <span>{t("reset", { date: time.format(resetsAt) })}</span>
            )}
            {cost && (
              <span>
                {usd.format(cost.used)} / {usd.format(cost.limit)}
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
