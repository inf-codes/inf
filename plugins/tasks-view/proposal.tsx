import { Button } from "@inf.codes/ui/components/button";
import { CalendarClock, ChevronRight, X } from "@inf.codes/ui/components/icons";
import {
  type Chat,
  errorMessage,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import { Editor } from "./editor";
import {
  type Agent,
  localZone,
  type Plan,
  type Proposal,
  type Review,
  type Task,
} from "./model";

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
  proposal: Review;
  resolved(saved?: Task): void;
}) {
  const { t: tr } = useI18n("ui");
  const { plugin } = useCore();
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { plan, source, turnId } = proposal;
  async function dismiss() {
    if (!("proof" in proposal)) return;
    setBusy(true);
    try {
      await plugin(backend, "dismissProposal", {
        source,
        turnId,
        proof: proposal.proof,
      });
      resolved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article
      aria-label={tr("Automation draft")}
      className="min-w-0 rounded-2xl border border-border bg-background p-3"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <CalendarClock
          className="size-5 shrink-0 text-brand"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 text-start">
          <div className="text-xs text-muted-foreground">
            {tr("Automation draft")}
            {"fromMessage" in proposal && " " + tr("· From saved message")}
          </div>
          <div className="truncate text-sm font-medium" dir="auto">
            {plan.title}
          </div>
        </div>
        {"proof" in proposal && (
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground pointer-coarse:size-10"
            disabled={busy}
            onClick={dismiss}
            aria-label={tr("Dismiss automation draft")}
          >
            <X />
          </Button>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 ps-7.5">
        <div className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
          {when(plan)} · {plan.steps.length}{" "}
          {plan.steps.length === 1 ? tr("step") : tr("steps")}
        </div>
        <Button
          variant="secondary"
          className="h-8 pointer-coarse:h-10"
          disabled={busy}
          onClick={() => setReview(true)}
        >
          {tr("Review automation")} <ChevronRight aria-hidden="true" />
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
            if (result) resolved(result);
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

type MessagePreview = {
  tag: string;
  data: Record<string, unknown>;
  chatId: string;
  turnId: string;
  archived?: boolean;
};

type CheckedDraft = { plan: Plan; agent: Agent; created: boolean };

function SavedDraft({ preview }: { preview: MessagePreview }) {
  const { t: tr } = useI18n("ui");
  const { query } = useCore();
  const [params] = useState(() => ({
    draft: preview.data,
    timezone: localZone(),
    source: preview.chatId,
    turnId: preview.turnId,
  }));
  const [draft, setDraft] = useState<CheckedDraft | null>();
  useEffect(() => {
    let live = true;
    // The owner validates the untrusted message and supplies its own agent.
    // No tool invocation or proposal proof is recovered from a transcript.
    void query<CheckedDraft>("plugin.call", {
      plugin: backend,
      method: "preview",
      params,
    }).then(
      (result) => {
        if (live)
          setDraft(result?.plan && result.agent?.provider ? result : null);
      },
      () => {
        if (live) setDraft(null);
      },
    );
    return () => {
      live = false;
    };
  }, [query, params]);
  if (draft === undefined)
    return (
      <span aria-busy="true" className="text-sm text-muted-foreground">
        {tr("Checking draft…")}
      </span>
    );
  if (!draft) return null;
  if (draft.created)
    return (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <CalendarClock className="size-4 shrink-0" aria-hidden="true" />
        {tr("Task created ·")} <bdi>{draft.plan.title}</bdi>
      </p>
    );
  return (
    <Draft
      proposal={{
        fromMessage: true,
        source: params.source,
        turnId: params.turnId,
        agent: draft.agent,
        plan: draft.plan,
      }}
      resolved={(task) => {
        if (task) setDraft({ ...draft, created: true, plan: task.plan });
      }}
    />
  );
}

export function AutomationProposals({
  chat,
  preview,
}: {
  chat?: Chat;
  preview?: MessagePreview;
}) {
  const { state, error } = useCore();
  if (
    error ||
    !state?.plugins.some(
      (item) => item.id === backend && item.enabled !== false,
    )
  )
    return null;
  if (preview) {
    if (
      chat ||
      preview.tag !== "PROPOSE_AUTOMATION" ||
      preview.archived ||
      !preview.chatId ||
      !preview.turnId ||
      !state.chats.some((item) => item.id === preview.chatId && !item.archived)
    )
      return null;
    return (
      <SavedDraft
        key={`${state.identity.nodeId}/${preview.chatId}/${preview.turnId}`}
        preview={preview}
      />
    );
  }
  if (!chat || chat.archived) return null;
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
