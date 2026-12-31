import gitDiff from "@iconify-icons/ph/git-diff";
import { Button } from "@inf.codes/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { Icon, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

export type Change = { path: string; status: string };

export function statusLabel(status: string) {
  if (status === "??") return "New";
  if (/^(DD|AU|UD|UA|DU|AA|UU)$/.test(status)) return "Conflict";
  const action = status.includes("D")
    ? "Deleted"
    : status.includes("A")
      ? "Added"
      : "Modified";
  if (status[0] === " ") return action;
  return status[1] === " " ? `${action} · staged` : `${action} · partial`;
}

export function ChangesButton({
  workspaceId,
  active,
  toggle,
}: {
  workspaceId: string;
  active: boolean;
  toggle(): void;
}) {
  const { state, query, error } = useCore();
  const [count, setCount] = useState<number>();
  const revision = state?.cursor;
  // Wait for a quiet moment instead of spawning git on each token delta.
  // External edits become visible when switching back to this window.
  useEffect(() => {
    if (error) {
      setCount(undefined);
      return;
    }
    let live = true;
    let loading = false;
    function read() {
      if (loading || document.hidden) return;
      loading = true;
      void query<Change[]>("plugin.call", {
        plugin: "inf.files",
        method: "status",
        params: { workspaceId },
      })
        .then((entries) => {
          if (live)
            setCount(Array.isArray(entries) ? entries.length : undefined);
        })
        .catch(() => {
          if (live) setCount(undefined);
        })
        .finally(() => {
          loading = false;
        });
    }
    const timer = setTimeout(read, 320);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [workspaceId, query, revision, active, error]);
  const summary =
    count === undefined
      ? "Review Git changes"
      : count === 0
        ? "Working tree clean"
        : `${count} changed ${count === 1 ? "file" : "files"} in this worktree`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            aria-label="Open Git changes"
            aria-pressed={active}
            aria-description={summary}
            variant="ghost"
            size="sm"
            className="h-9 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground md:h-7"
            onClick={toggle}
          />
        }
      >
        <Icon glyph={gitDiff} size={16} />
        <span className="hidden md:inline">Changes</span>
        {!!count && (
          <span className="rounded-md bg-foreground/10 px-1.5 text-[11px] leading-4 text-foreground tabular-nums max-[380px]:hidden">
            {count}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="bottom">{summary}</TooltipContent>
    </Tooltip>
  );
}
