import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  ArrowDown,
  ArrowUp,
  Plus,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { errorMessage, useI18n } from "@inf.codes/ui-runtime";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  dateTime,
  endedOnce,
  freehand,
  localZone,
  maxSteps,
  type Plan,
  type Review,
  type Task,
  zones,
} from "./model";
import { useOwner } from "./sources";
import { Timing } from "./timing";

function Steps({
  steps,
  update,
}: {
  steps: string[];
  update(steps: string[]): void;
}) {
  const { t: tr } = useI18n("ui");
  const prefix = useId();
  const next = useRef(steps.length);
  const keys = useRef(steps.map((_, i) => i));
  const multiple = steps.length > 1;
  function focus(index: number) {
    requestAnimationFrame(() =>
      document.getElementById(`${prefix}-${keys.current[index]}`)?.focus(),
    );
  }
  function move(index: number, to: number) {
    const values = [...steps];
    values.splice(to, 0, ...values.splice(index, 1));
    keys.current.splice(to, 0, ...keys.current.splice(index, 1));
    update(values);
    focus(to);
  }
  return (
    <div className="grid min-w-0 gap-2">
      {steps.map((value, i) => {
        const id = `${prefix}-${keys.current[i]}`;
        const number = i + 1;
        return (
          <div className="grid min-w-0 gap-1.5" key={id}>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={id}>
                {multiple ? `Step ${number}` : tr("Agent instruction")}
              </Label>
              {multiple && (
                <div className="flex shrink-0 gap-0.5 text-muted-foreground [&_button]:pointer-coarse:size-10">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Move step ${number} up`}
                    disabled={!i}
                    onClick={() => move(i, i - 1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Move step ${number} down`}
                    disabled={i === steps.length - 1}
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove step ${number}`}
                    onClick={() => {
                      keys.current.splice(i, 1);
                      update(steps.filter((_, n) => n !== i));
                      focus(Math.min(i, steps.length - 2));
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
            <Textarea
              id={id}
              dir="auto"
              name={`instruction-${number}`}
              value={value}
              required
              maxLength={4096}
              rows={2}
              placeholder={tr("Check the build and summarize any failures.")}
              className="max-h-44 min-h-16 resize-y"
              onChange={(event) => {
                const values = [...steps];
                values[i] = event.target.value;
                update(values);
              }}
            />
          </div>
        );
      })}
      {steps.length < maxSteps && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ms-1 w-fit px-1 text-muted-foreground pointer-coarse:min-h-10"
          onClick={() => {
            keys.current.push(next.current++);
            update([...steps, ""]);
            focus(steps.length);
          }}
        >
          <Plus aria-hidden="true" /> {tr("Add step")}
        </Button>
      )}
    </div>
  );
}

function Preview({
  schedule,
  timezone,
}: {
  schedule: Plan["schedule"];
  timezone: string;
}) {
  const { t: tr, locale } = useI18n("ui");
  const { query } = useOwner();
  const [preview, set] = useState<{ nextAt: number } | { error: string }>();
  useEffect(() => {
    let stale = false;
    set(undefined);
    const timer = setTimeout(
      () =>
        void query<{ nextAt: number }>("plugin.call", {
          plugin: "inf.automation",
          method: "preview",
          params: { schedule, timezone },
        }).then(
          (value) => {
            if (!stale) set(value);
          },
          (e) => {
            if (!stale) set({ error: errorMessage(e) });
          },
        ),
      250,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, schedule, timezone]);
  return (
    <p className="text-xs text-muted-foreground" aria-live="polite">
      {!preview
        ? tr("Calculating the next run…")
        : "error" in preview
          ? preview.error
          : tr("Next run · {time}", {
              time: dateTime(preview.nextAt, timezone, locale),
            })}
    </p>
  );
}

export function Editor({
  task,
  proposal,
  initial,
  projectId,
  close,
}: {
  task?: Task;
  proposal?: Review;
  initial?: string;
  projectId?: string;
  close: (saved?: Task) => void;
}) {
  const { t: tr } = useI18n("ui");
  const { state, plugin, selected } = useOwner();
  const chats =
    state?.chats.filter(
      (chat) =>
        !chat.archived &&
        (!projectId ||
          state.workspaces.some(
            (w) => w.id === chat.workspaceId && w.projectId === projectId,
          )) &&
        (chat.hasMore ||
          state.turns.some(
            (turn) => turn.chatId === chat.id && turn.status === "completed",
          )),
    ) ?? [];
  const [source, choose] = useState(
    proposal?.source ??
      task?.source ??
      (initial ? chats.find((c) => c.id === initial)?.id : chats[0]?.id) ??
      "",
  );
  const [data, set] = useState<Plan>(
    () =>
      proposal?.plan ??
      task?.plan ?? {
        title: "",
        steps: [""],
        schedule: { kind: "delay", minutes: 60 },
        timezone: localZone(),
        target: "source",
      },
  );
  const [requestId] = useState(
    () =>
      crypto.randomUUID?.() ??
      crypto.getRandomValues(new Uint32Array(4)).join("-"),
  );
  const [error, fail] = useState("");
  const [busy, save] = useState(false);
  const saving = useRef(false);
  const restart = task && endedOnce(task);
  const turn = state?.turns
    .slice()
    .reverse()
    .find((t) => t.chatId === source && t.status === "completed");
  const provider =
    proposal?.agent.provider ?? task?.agent.provider ?? turn?.providerId;
  const turnId = proposal?.turnId ?? turn?.id;
  const [approved, approve] = useState<string>();
  const accessHint = useId();
  const needsAccess = provider === freehand && !task;
  const allowed = !needsAccess || (!!turnId && turnId === approved);
  const title =
    data.title.trim() || data.steps[0].trim().split("\n")[0].slice(0, 80);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving.current || !source || !title || !allowed) return;
    saving.current = true;
    save(true);
    fail("");
    const verified = proposal && "proof" in proposal ? proposal : undefined;
    const access = needsAccess ? { freehandFullAccess: true } : {};
    const plan = {
      ...data,
      title,
      steps: data.steps.map((step) => step.trim()),
    };
    try {
      const result = await plugin<Task>(
        "inf.automation",
        verified
          ? "confirmProposal"
          : task
            ? restart
              ? "restart"
              : "edit"
            : "create",
        verified
          ? {
              source,
              turnId: verified.turnId,
              proof: verified.proof,
              plan,
              ...access,
            }
          : task
            ? { id: task.id, version: task.version, plan }
            : {
                source,
                turnId,
                ...access,
                // Reopening the same saved reply after a lost response must
                // reuse its creation receipt, even on another paired device.
                requestId: proposal ? `message:${proposal.turnId}` : requestId,
                plan,
              },
      );
      close(result);
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      saving.current = false;
      save(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[34rem]">
        <DialogTitle>
          {proposal
            ? tr("Review automation")
            : task
              ? restart
                ? tr("Restart task")
                : tr("Edit task")
              : tr("New task")}
        </DialogTitle>
        <DialogDescription>
          {proposal &&
            "fromMessage" in proposal &&
            tr(
              "This draft comes from a saved message. Review the instructions and schedule before confirming.",
            ) + " "}
          {selected ?? tr("This computer")}{" "}
          {tr("· Keep Inf running on the source computer.")}
        </DialogDescription>
        <form className="grid min-w-0 gap-4" onSubmit={submit}>
          <Label className="flex-col items-stretch gap-1.5">
            {tr("Source chat")}
            <NativeSelect
              className="w-full [&_select]:truncate"
              value={source}
              disabled={!!task || !!proposal}
              required
              onChange={(e) => {
                approve(undefined);
                choose(e.target.value);
              }}
            >
              {!chats.some((c) => c.id === source) && (
                <NativeSelectOption value={source}>
                  {task ? tr("Chat unavailable") : tr("Choose a chat")}
                </NativeSelectOption>
              )}
              {chats.map((c) => (
                <NativeSelectOption key={c.id} value={c.id}>
                  {c.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          <p className="-mt-2 text-xs text-muted-foreground">
            {!source
              ? tr("Complete a turn with an agent in a chat first.")
              : [
                  provider === freehand ? "Freehand" : provider,
                  proposal?.agent.model ?? task?.agent.model ?? turn?.model,
                ]
                  .filter(Boolean)
                  .join(" · ") ||
                tr("Uses the last successful turn in this chat.")}
          </p>
          <Label className="flex-col items-stretch gap-1.5">
            {tr("Title")}
            <Input
              value={data.title}
              maxLength={80}
              onChange={(e) => set({ ...data, title: e.target.value })}
              placeholder={tr("From the first instruction")}
            />
          </Label>
          <Steps
            steps={data.steps}
            update={(steps) => set({ ...data, steps })}
          />
          <div className="grid min-w-0 gap-2">
            <Timing
              value={data.schedule}
              onChange={(schedule) => set({ ...data, schedule })}
            />
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Label className="flex-col items-stretch gap-1.5">
              {tr("Time zone")}
              <NativeSelect
                className="w-full"
                value={data.timezone}
                onChange={(e) => set({ ...data, timezone: e.target.value })}
              >
                {zones(data.timezone).map((zone) => (
                  <NativeSelectOption key={zone} value={zone}>
                    {zone}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Label>
            <Label className="flex-col items-stretch gap-1.5">
              {tr("Run in")}
              <NativeSelect
                className="w-full"
                value={data.target}
                onChange={(e) =>
                  set({
                    ...data,
                    target: e.target.value === "new" ? "new" : "source",
                  })
                }
              >
                <NativeSelectOption value="source">
                  {tr("Same chat")}
                </NativeSelectOption>
                <NativeSelectOption value="new">
                  {tr("New chat")}
                </NativeSelectOption>
              </NativeSelect>
            </Label>
          </div>
          <Preview timezone={data.timezone} schedule={data.schedule} />
          {provider === freehand && (
            <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              {needsAccess && (
                <Label className="leading-snug">
                  <Checkbox
                    checked={allowed}
                    disabled={busy}
                    aria-label={tr(
                      "Allow Freehand full access for every run of this task",
                    )}
                    aria-describedby={accessHint}
                    onCheckedChange={(checked) =>
                      approve(checked ? turnId : undefined)
                    }
                  />
                  {tr("Allow Freehand full access for every run of this task")}
                </Label>
              )}
              <p id={accessHint} className="text-sm text-destructive">
                {tr(
                  "Freehand can run commands, access the network and edit files outside the project on {device} without asking.",
                  {
                    device:
                      selected && selected !== "This computer"
                        ? selected
                        : tr("this computer"),
                  },
                )}
              </p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {tr(
              "Each step starts an agent turn and may incur provider charges.",
            )}
          </p>
          {error && (
            <p role="alert" className="wrap-anywhere text-danger">
              {error}
            </p>
          )}
          <footer className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => close()}
            >
              {tr("Cancel")}
            </Button>
            <Button
              type="submit"
              disabled={
                busy ||
                !source ||
                !title ||
                !allowed ||
                data.steps.some((s) => !s.trim())
              }
            >
              {busy
                ? tr("Saving…")
                : task
                  ? restart
                    ? tr("Restart task")
                    : tr("Save changes")
                  : proposal
                    ? tr("Confirm and schedule")
                    : tr("Create task")}
            </Button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
