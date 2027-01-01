import merge from "@iconify-icons/ph/git-merge";
import pull from "@iconify-icons/ph/git-pull-request";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleX,
  Clock,
  MessageSquare,
} from "@inf.codes/ui/components/icons";
import { Icon, useI18n } from "@inf.codes/ui-runtime";
import { useState } from "react";
import type { Page, ProjectRepo, Reference, WorkItem } from "./model";
import { Feedback, useRead } from "./session";
import type { WorkFilter } from "./work-filter";

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function ago(iso: string) {
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000);
  if (!Number.isFinite(seconds)) return "—";
  for (const [scale, unit] of [
    [31536000, "year"],
    [2592000, "month"],
    [604800, "week"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ] as const) {
    if (Math.abs(seconds) >= scale)
      return relative.format(Math.round(seconds / scale), unit);
  }
  return "Just now";
}

function Checks({ result }: { result: string | null }) {
  const { t: tr } = useI18n("ui");
  if (!result) return <span className="text-muted-foreground">—</span>;
  const passed = result === "SUCCESS";
  const failed = result === "FAILURE" || result === "ERROR";
  const Mark = passed ? CircleCheck : failed ? CircleX : Clock;
  return (
    <span
      className="gh-checks"
      data-tone={passed ? "open" : failed ? "closed" : "waiting"}
    >
      <Mark className="size-3.5" />{" "}
      {passed ? tr("Passed") : failed ? tr("Failed") : tr("Pending")}
    </span>
  );
}
const labels = { OPEN: "Open", CLOSED: "Closed", MERGED: "Merged" };
function mergeLabel(row: WorkItem) {
  if (row.state !== "OPEN") return labels[row.state];
  if (row.draft) return "Draft";
  return row.mergeable === "CONFLICTING"
    ? "Conflicts"
    : row.mergeable === "MERGEABLE"
      ? "Mergeable"
      : "—";
}

export type Inspect = (
  target: Reference,
  start: boolean,
  workspaceId?: string,
) => void;

export function WorkTable({
  filter,
  repos,
  project,
  inspect,
}: {
  filter: WorkFilter;
  repos: string[];
  project?: ProjectRepo;
  inspect: Inspect;
}) {
  const { t: tr, locale } = useI18n("ui");
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [index, go] = useState(0);
  const { data, loading, error, refresh } = useRead<Page<WorkItem>>("work", {
    ...filter,
    repos,
    after: cursors[index],
  });
  const pr = filter.kind === "pr";
  const jump = (page: number) => {
    if (!loading) go(page);
  };
  const more = () => {
    if (!data?.next || loading) return;
    setCursors([...cursors.slice(0, index + 1), data.next]);
    go(index + 1);
  };
  return (
    <>
      <div key={index} className="gh-results" aria-busy={loading}>
        <table
          className="gh-table"
          aria-label={pr ? tr("Pull requests") : tr("Issues")}
        >
          <thead>
            <tr>
              <th className="gh-id">ID</th>
              <th>{tr("Title / Context")}</th>
              <th className="gh-people">
                {pr ? tr("Reviewers") : tr("Assignees")}
              </th>
              {pr ? (
                <>
                  <th className="gh-check">{tr("Checks")}</th>
                  <th className="gh-merge">{tr("Merge")}</th>
                </>
              ) : (
                <th className="gh-merge">{tr("Comments")}</th>
              )}
              <th className="gh-updated">{tr("Updated")}</th>
              <th className="gh-start">
                <span className="sr-only">{tr("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.nodes.map((row) => {
              const target = {
                repo: row.repo,
                kind: filter.kind,
                number: row.number,
              };
              const people = pr
                ? row.reviewers
                : row.assignees.map((entry) => entry.name);
              const tone =
                row.draft && row.state === "OPEN"
                  ? "draft"
                  : row.state.toLowerCase();
              return (
                <tr key={row.id}>
                  <td className="gh-id">
                    <button
                      type="button"
                      className="gh-ref"
                      data-tone={tone}
                      aria-label={row.repo + " #" + row.number}
                      onClick={() =>
                        inspect(target, false, project?.workspaceId)
                      }
                    >
                      {pr ? (
                        <Icon
                          glyph={row.state === "MERGED" ? merge : pull}
                          size={14}
                        />
                      ) : (
                        <Circle className="size-3.5" />
                      )}
                      #{row.number}
                    </button>
                  </td>
                  <td className="gh-heading">
                    <button
                      className="gh-subject"
                      type="button"
                      onClick={() =>
                        inspect(target, false, project?.workspaceId)
                      }
                    >
                      <span className="truncate">{row.title}</span>
                      <span className="gh-state" data-tone={tone}>
                        {tone === "draft" ? tr("Draft") : labels[row.state]}
                      </span>
                    </button>
                    <div className="gh-meta">
                      <span>{row.author}</span>
                      <span>{row.repo}</span>
                      {!!row.labels.length && (
                        <span>
                          {row.labels.map((label) => label.name).join(" · ")}
                        </span>
                      )}
                      {pr && (
                        <span className="gh-inline-checks">
                          <Checks result={row.checks} />
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="gh-people" title={people.join(", ")}>
                    <span className="block truncate">
                      {people.join(", ") || "—"}
                    </span>
                  </td>
                  {pr ? (
                    <>
                      <td className="gh-check">
                        <Checks result={row.checks} />
                      </td>
                      <td className="gh-merge">
                        <span className="gh-merge-badge">
                          <Icon glyph={merge} size={13} />
                          {mergeLabel(row)}
                        </span>
                      </td>
                    </>
                  ) : (
                    <td className="gh-merge">
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="size-3.5" />
                        {row.commentCount}
                      </span>
                    </td>
                  )}
                  <td className="gh-updated">
                    <time
                      dateTime={row.updatedAt}
                      title={new Date(row.updatedAt).toLocaleString(locale)}
                    >
                      {ago(row.updatedAt)}
                    </time>
                  </td>
                  <td className="gh-start">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        inspect(target, true, project?.workspaceId)
                      }
                    >
                      {tr("Start")} <ArrowRight />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="gh-response">
          <Feedback loading={loading && !data} error={error} retry={refresh} />
          {!loading && !error && !data?.nodes.length && (
            <>
              <h2 className="text-base font-medium">
                {tr("No matching GitHub work")}
              </h2>
              <p className="mt-1 text-[13px] text-muted-foreground">
                {tr("Change the query or clear it.")}
              </p>
            </>
          )}
        </div>
      </div>
      {(index > 0 || data?.next) && (
        <nav aria-label={tr("GitHub pages")} className="gh-pages">
          <Button
            variant="ghost"
            size="sm"
            disabled={loading || !index}
            onClick={() => jump(index - 1)}
          >
            <ChevronDown className="rotate-90" />
            {tr("Previous")}
          </Button>
          {cursors.map(
            (cursor, i) =>
              Math.abs(i - index) <= 1 && (
                <Button
                  key={cursor ?? "first"}
                  size="icon-sm"
                  variant={i === index ? "secondary" : "ghost"}
                  disabled={loading}
                  aria-current={i === index ? "page" : undefined}
                  onClick={() => jump(i)}
                >
                  {i + 1}
                </Button>
              ),
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={loading || !data?.next}
            onClick={more}
          >
            {tr("Next")}
            <ChevronRight />
          </Button>
        </nav>
      )}
    </>
  );
}
