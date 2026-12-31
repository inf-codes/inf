import { Button } from "@inf.codes/ui/components/button";
import { CalendarClock, ChevronRight, X } from "@inf.codes/ui/components/icons";
import { type Chat, errorMessage, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import { Editor } from "./editor";
import { localZone, type Plan, type Proposal } from "./model";

const backend = "inf.automation";

function when({ schedule, timezone }: Plan) {
  switch (schedule.kind) {
    case "delay":
      return `${schedule.minutes} min after confirmation`;
    case "once":
      return `${schedule.at.replace("T", " ")} · ${timezone}`;
    case "cron":
      return `${schedule.expression} · ${timezone}`;
  }
}

function Draft({
  proposal,
  resolved,
}: {
  proposal: Proposal;
  resolved(): void;
}) {
  const { plugin } = useCore();
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { plan, proof, source, turnId } = proposal;
  async function dismiss() {
    setBusy(true);
    try {
      await plugin(backend, "dismissProposal", { source, turnId, proof });
      resolved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article
      aria-label="Automation draft"
      className="min-w-0 rounded-2xl border border-border bg-background p-3"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <CalendarClock
          className="size-5 shrink-0 text-brand"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 text-start">
          <div className="text-xs text-muted-foreground">Automation draft</div>
          <div className="truncate text-sm font-medium" dir="auto">
            {plan.title}
          </div>
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          className="text-muted-foreground pointer-coarse:size-10"
          disabled={busy}
          onClick={dismiss}
          aria-label="Dismiss automation draft"
        >
          <X />
        </Button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 ps-7.5">
        <div className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
          {when(plan)} · {plan.steps.length}{" "}
          {plan.steps.length === 1 ? "step" : "steps"}
        </div>
        <Button
          variant="secondary"
          className="h-8 pointer-coarse:h-10"
          disabled={busy}
          onClick={() => setReview(true)}
        >
          Review automation <ChevronRight aria-hidden="true" />
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger wrap-anywhere">
          {error}
        </p>
      )}
      {review && (
        <Editor
          proposal={proposal}
          close={(result) => {
            setReview(false);
            if (result) resolved();
          }}
        />
      )}
    </article>
  );
}

function Pending({ source, last }: { source: string; last?: string }) {
  const { query } = useCore();
  const [drafts, setDrafts] = useState<Proposal[]>([]);
  const [revision, refresh] = useState(0);
  // One read on entry and after a completed reply, never per token. While
  // a review is pending, check for decisions made on another paired device.
  const watching = drafts.length > 0;
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function read() {
      try {
        const rows = await query<Proposal[]>("plugin.call", {
          plugin: backend,
          method: "proposals",
          params: { source },
        });
        if (live)
          setDrafts(
            rows.map((item) =>
              item.plan.timezone === "local"
                ? { ...item, plan: { ...item.plan, timezone: localZone() } }
                : item,
            ),
          );
      } catch {
        // Older peers may not support automation proposals.
      }
      if (live && watching) timer = window.setTimeout(read, 8000);
    }
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, source, last, watching, revision]);
  return drafts.map((draft) => (
    <Draft
      key={draft.turnId}
      proposal={draft}
      resolved={() => {
        setDrafts((items) =>
          items.filter((item) => item.turnId !== draft.turnId),
        );
        refresh((n) => n + 1);
      }}
    />
  ));
}

export function AutomationProposals({ chat }: { chat?: Chat }) {
  const { state, error } = useCore();
  if (
    !chat ||
    chat.archived ||
    error ||
    !state?.plugins.some(
      (item) => item.id === backend && item.enabled !== false,
    )
  )
    return null;
  const last = state.turns
    .slice()
    .reverse()
    .find((turn) => turn.chatId === chat.id && turn.status === "completed");
  return (
    <Pending
      key={`${state.identity.nodeId}/${chat.id}`}
      source={chat.id}
      last={last?.id}
    />
  );
}
