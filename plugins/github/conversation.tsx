import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowUpRight,
  Circle,
  CircleCheck,
  CircleX,
  Clock,
  RefreshCw,
} from "@inf.codes/ui/components/icons";
import { useI18n } from "@inf.codes/ui-runtime";
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { link, type Pull, type Reference } from "./model";

const markdownPlugins = [remarkGfm];
// GitHub descriptions, including image URLs and raw HTML, are untrusted.
// Links require a click and leave the app. Never load embedded resources.
export const Body = memo(function Body({ text }: { text: string }) {
  return (
    <div className="gh-md select-text">
      <ReactMarkdown
        remarkPlugins={markdownPlugins}
        skipHtml
        components={{
          a: ({ children, href }) =>
            href && /^https:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt }) => <span>{alt}</span>,
          input: ({ checked }) => (
            <input type="checkbox" checked={!!checked} disabled />
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

export function Checks({
  pull,
  target,
  refresh,
  busy,
  expanded = false,
  more,
}: {
  pull: Pull;
  target: Reference;
  refresh: () => void;
  busy: boolean;
  expanded?: boolean;
  more?: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const checks = pull.checks;
  const rows = checks?.nodes.slice(0, expanded ? 100 : 8) ?? [];
  const state = checks?.state;
  const count = checks?.total ?? 0;
  const summary = !count
    ? "No checks reported"
    : state === "SUCCESS"
      ? "All checks passing"
      : state === "PENDING" || state === "EXPECTED"
        ? "Checks in progress"
        : "Checks need attention";
  return (
    <section className="gh-check-list">
      <header>
        <CheckIcon state={state} />
        <div className="min-w-0 flex-1">
          <h3>{tr("Checks")}</h3>
          <span>{summary}</span>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("Refresh checks")}
          disabled={busy}
          onClick={refresh}
        >
          <RefreshCw className={busy ? "animate-spin" : ""} />
        </Button>
        <a
          className="gh-open-checks"
          href={link(target) + "/checks"}
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub <ArrowUpRight className="size-3.5" />
        </a>
      </header>
      <ul>
        {rows.map((entry, i) => {
          const result = entry.state.replaceAll("_", " ").toLowerCase();
          const contents = (
            <>
              <CheckIcon state={entry.state} />
              <span className="min-w-0 flex-1 truncate" title={entry.name}>
                {entry.name}
              </span>
              <span className="text-xs text-muted-foreground capitalize">
                {result}
              </span>
              {entry.url && <ArrowUpRight className="size-3.5" />}
            </>
          );
          return (
            <li key={entry.name + i}>
              {entry.url ? (
                <a target="_blank" rel="noopener noreferrer" href={entry.url}>
                  {contents}
                </a>
              ) : (
                <div>{contents}</div>
              )}
            </li>
          );
        })}
      </ul>
      {count > rows.length &&
        (more ? (
          <Button size="sm" className="w-full" variant="ghost" onClick={more}>
            {tr("View all")} {count} {tr("checks")}
          </Button>
        ) : (
          <p className="px-3 py-2 text-muted-foreground">
            {tr("Showing")} {rows.length} {tr("of")} {count}
            {tr(". Open GitHub to see all checks.")}
          </p>
        ))}
    </section>
  );
}
function CheckIcon({ state }: { state?: string }) {
  if (state === "SUCCESS")
    return (
      <CircleCheck className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
    );
  if (
    ["ERROR", "FAILURE", "TIMED_OUT", "ACTION_REQUIRED"].includes(state ?? "")
  )
    return <CircleX className="size-4 shrink-0 text-destructive" />;
  if (!state || ["SKIPPED", "NEUTRAL", "CANCELLED", "STALE"].includes(state))
    return <Circle className="size-4 shrink-0 text-muted-foreground" />;
  return (
    <Clock className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
  );
}
