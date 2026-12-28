import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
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
import { Segmented } from "@inf.codes/ui/components/segmented";
import { SelectField } from "@inf.codes/ui/components/select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { chats } from "../chats/model";
import { projects } from "../projects/model";
import {
  endedOnce,
  failure,
  initialPlan,
  maxSteps,
  type Origin,
  type Plan,
  type Proposal,
  save,
  type Task,
  type TaskContext,
} from "./model";
import { NextRun, Timing, usePreview } from "./timing";

type Props = TaskContext & {
  nodeId: string;
  nodes?: string[];
  source?: string;
  task?: Task;
  proposal?: Proposal;
  close(saved: boolean): void;
};

function Steps({
  steps,
  update,
}: {
  steps: string[];
  update(steps: string[]): void;
}) {
  const { t } = useTranslation("automations");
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
                {multiple ? t("step", { number }) : t("instructions")}
              </Label>
              {multiple && (
                <div className="flex shrink-0 gap-0.5 text-muted-foreground [&_button]:pointer-coarse:size-10">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("up", { number })}
                    disabled={!i}
                    onClick={() => move(i, i - 1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("down", { number })}
                    disabled={i === steps.length - 1}
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("remove", { number })}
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
              placeholder={t("example")}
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
          <Plus aria-hidden="true" /> {t("add")}
        </Button>
      )}
    </div>
  );
}

export function Editor({
  nodeId: initialNode,
  nodes,
  source,
  task,
  proposal,
  close,
  ...context
}: Props) {
  const { t } = useTranslation("automations");
  const { state, dispatch, service } = context;
  const restart = task && endedOnce(task);
  const [nodeId, setNodeId] = useState(initialNode);
  const [data, setData] = useState<Plan>(
    () => task?.plan ?? proposal?.plan ?? initialPlan(),
  );
  const [requestId] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const name = useId();
  const target = useId();
  const chatLabel = useId();
  const footerHint = useId();
  const online = state.nodes[nodeId]?.online === true;
  const preview = usePreview(dispatch, nodeId, online, data);
  const candidates = useMemo(
    () => chats({ state, dispatch }).filter(({ item }) => !item.archived),
    [state, dispatch],
  );
  const available = useCallback(
    (owner: string) =>
      candidates.flatMap(({ nodeId, item }) => {
        if (nodeId !== owner) return [];
        const turn = service?.turn(state, owner, item.id);
        return turn?.status === "completed"
          ? [
              {
                value: item.id,
                label: item.title,
                origin: {
                  source: item.id,
                  turnId: turn.id,
                  agent: turn.choice,
                },
              },
            ]
          : [];
      }),
    [candidates, service, state],
  );
  const choices = useMemo(() => available(nodeId), [available, nodeId]);
  // Keep the user's choice stable if another device changes the chat,
  // switches providers or leaves a different single chat in the list.
  const [choice, setChoice] = useState<Origin | undefined>(() =>
    source
      ? choices.find(({ value }) => value === source)?.origin
      : choices.length === 1
        ? choices[0].origin
        : undefined,
  );
  const selected = task?.source ?? proposal?.source ?? choice?.source;
  const chat = candidates.find(
    (row) => row.nodeId === nodeId && row.item.id === selected,
  )?.item;
  const origin =
    proposal ??
    choices.find(
      ({ value, origin }) =>
        value === choice?.source && origin.turnId === choice.turnId,
    )?.origin;
  const agent = task?.agent ?? origin?.agent;
  const project = useMemo(
    () =>
      projects({ state, dispatch }).find(
        (row) => row.nodeId === nodeId && row.item.id === chat?.projectId,
      )?.item,
    [state, dispatch, nodeId, chat?.projectId],
  );
  const locked = saving || error === "unknown";
  const update = (values: Partial<Plan>) => {
    setData((current) => ({ ...current, ...values }));
    if (!locked) setError(undefined);
  };
  async function submit(form: HTMLFormElement) {
    if (locked || !online || !preview?.nextAt || !chat) return;
    if (!task && !origin) {
      setError("source");
      return;
    }
    const steps = data.steps.map((text) => text.trim());
    const missing = steps.findIndex((text) => !text);
    if (missing !== -1) {
      setError("step");
      form.querySelectorAll("textarea")[missing]?.focus();
      return;
    }
    const title =
      data.title.trim() ||
      Array.from(steps[0].replace(/\s+/gu, " ")).slice(0, 80).join("");
    const plan = { ...data, title, steps };
    if (new TextEncoder().encode(JSON.stringify(plan)).length > 12 * 1024) {
      setError("size");
      return;
    }
    setSaving(true);
    try {
      if (task) await save(dispatch, nodeId, plan, { task });
      else if (origin)
        await save(dispatch, nodeId, plan, {
          origin,
          requestId: proposal ? undefined : requestId,
        });
      close(true);
    } catch (reason) {
      setError(failure(reason));
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close(false);
      }}
    >
      <DialogContent
        closeLabel={t("close")}
        className="flex max-h-[calc(100dvh-1.5rem)] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 [overflow-wrap:anywhere] sm:max-w-[34rem]"
      >
        <DialogHeader className="shrink-0 gap-1 px-4 pt-4 pe-12 sm:px-5 sm:pt-5">
          <DialogTitle>
            {t(restart ? "restart" : task ? "editTask" : "newTask")}
          </DialogTitle>
          <DialogDescription className="flex flex-wrap gap-x-1.5 text-xs">
            {[nodeId, project?.name, agent?.provider, agent?.model]
              .filter(Boolean)
              .join(" · ")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(event.currentTarget);
          }}
        >
          <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
            <fieldset disabled={locked} className="min-w-0 space-y-4">
              {nodes && nodes.length > 1 && (
                <SelectField
                  aria-label={t("computer")}
                  className="h-10 w-full sm:h-9"
                  items={nodes.map((id) => ({ value: id, label: id }))}
                  value={nodeId}
                  onValueChange={(id) => {
                    setNodeId(id);
                    const options = available(id);
                    setChoice(
                      options.length === 1 ? options[0].origin : undefined,
                    );
                    setError(undefined);
                  }}
                />
              )}
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={name}>{t("name")}</Label>
                  <Input
                    type="text"
                    name="title"
                    autoComplete="off"
                    dir="auto"
                    maxLength={80}
                    id={name}
                    placeholder={t("fromInstruction")}
                    value={data.title}
                    className="h-10 sm:h-9"
                    onChange={(event) => update({ title: event.target.value })}
                  />
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <span className="text-sm font-medium" id={chatLabel}>
                    {t("source")}
                  </span>
                  {proposal || task ? (
                    <span className="self-center text-sm" dir="auto">
                      {chat?.title ?? t("missing")}
                    </span>
                  ) : (
                    <SelectField
                      virtualized
                      aria-labelledby={chatLabel}
                      placeholder={t("choose")}
                      items={choices}
                      value={origin?.source ?? null}
                      className="h-10 w-full sm:h-9"
                      onValueChange={(id) => {
                        setChoice(
                          choices.find(({ value }) => value === id)?.origin,
                        );
                        setError(undefined);
                      }}
                    />
                  )}
                </div>
              </div>
              <Steps steps={data.steps} update={(steps) => update({ steps })} />
              <Timing
                plan={data}
                update={update}
                preview={preview}
                footerHint={restart ? footerHint : undefined}
              />
              <div className="grid min-w-0 gap-2">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span id={target} className="font-medium">
                    {t("destination")}
                  </span>
                  <div className="min-w-0 grow sm:grow-0 [&_.ui-segment]:min-h-8 [&_.ui-segment]:pointer-coarse:min-h-10">
                    <Segmented
                      labelledBy={target}
                      items={[
                        { value: "source", label: t("same") },
                        { value: "new", label: t("new") },
                      ]}
                      value={data.target}
                      onValueChange={(value) => update({ target: value })}
                    />
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(data.target === "source" ? "sameHint" : "newHint")}{" "}
                  {t("grants")}
                </p>
              </div>
            </fieldset>
          </div>
          <div className="grid shrink-0 gap-2 border-t px-4 py-3 sm:px-5">
            {(error || !chat || (!task && !origin)) && (
              <p role="alert" className="text-sm">
                {t(`error.${error ?? "source"}`)}
              </p>
            )}
            {restart && (
              <>
                <p className="text-xs leading-relaxed">{t("restartHint")}</p>
                <NextRun
                  preview={preview}
                  zone={data.timezone}
                  showZone
                  id={footerHint}
                />
              </>
            )}
            {task?.paused && !restart && (
              <p className="text-xs text-muted-foreground">{t("keepPaused")}</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                className="min-h-10 sm:min-h-9"
                variant="ghost"
                disabled={saving}
                onClick={() => close(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="submit"
                className="min-h-10 sm:min-h-9"
                disabled={
                  locked ||
                  !online ||
                  !preview?.nextAt ||
                  !chat ||
                  (!task && !origin)
                }
              >
                {t(
                  saving
                    ? "saving"
                    : restart
                      ? "confirmRestart"
                      : task
                        ? "save"
                        : "confirm",
                )}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
