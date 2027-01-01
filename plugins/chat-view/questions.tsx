import {
  ApprovalCard,
  type ApprovalCardAnswers,
} from "@inf.codes/ui/agents/approval-card";
import { Button } from "@inf.codes/ui/components/button";
import {
  errorMessage,
  type Question,
  type Selection,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useState } from "react";

export function Questions({ chat }: Selection) {
  const { state } = useCore();
  const waiting = state?.turns.find(
    (t) => t.chatId === chat?.id && t.status === "waiting_for_input",
  );
  if (!waiting?.questions?.length || !waiting.interactionId) return null;
  return (
    <Questionnaire
      key={waiting.interactionId}
      turn={waiting}
      fields={waiting.questions}
    />
  );
}

function Questionnaire({ turn, fields }: { turn: Turn; fields: Question[] }) {
  const { t: tr } = useI18n("ui");
  const { plugin } = useCore();
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<ApprovalCardAnswers>(() =>
    Object.fromEntries(fields.map((q) => [q.id, { selected: [] }])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = fields[step];
  const last = step === fields.length - 1;
  async function send(answer?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const turnId = turn.id;
      if (answer === undefined)
        await plugin("inf.conversation", "cancel", { turnId });
      else
        await plugin("inf.conversation", "respond", {
          turnId,
          interactionId: turn.interactionId,
          answer,
        });
    } catch (e) {
      setError(errorMessage(e));
      if ((e as { code?: string })?.code !== "outcome_unknown") setBusy(false);
    }
  }
  function submit(values: ApprovalCardAnswers) {
    const response: Record<string, string[]> = Object.create(null);
    for (const [index, field] of fields.entries()) {
      const value = values[field.id];
      const custom = value?.custom?.trim();
      const parts = [...(value?.selected ?? []), ...(custom ? [custom] : [])];
      if (
        (field.required && !parts.length) ||
        (!field.multiSelect && parts.length > 1)
      ) {
        setError(
          field.multiSelect
            ? "Select at least one answer."
            : "Provide one answer.",
        );
        setStep(index);
        return;
      }
      if (custom && new TextEncoder().encode(custom).byteLength > 4096) {
        setStep(index);
        setError("Shorten this answer to 4 KB.");
        return;
      }
      if (parts.length) response[field.id] = parts;
    }
    void send(JSON.stringify(response));
  }
  function skip() {
    if (!current || current.required) return;
    const values = { ...answers, [current.id]: { selected: [] } };
    setAnswers(values);
    setError("");
    if (last) submit(values);
    else setStep(step + 1);
  }
  return (
    <fieldset
      data-slot="chat-questions"
      aria-label={turn.question ?? tr("Questions")}
      disabled={busy}
      className="mx-auto max-h-[85%] w-full min-w-0 max-w-3xl shrink-0 overflow-y-auto overscroll-contain px-3 pb-3 sm:px-5"
    >
      <ApprovalCard
        className="wrap-anywhere"
        step={step}
        onStepChange={(index) => {
          setStep(index);
          setError("");
        }}
        answers={answers}
        onAnswersChange={(value) => {
          setAnswers(value);
          setError("");
        }}
        status={busy ? "submitting" : "pending"}
        onSubmit={submit}
        questions={fields.map((q) => ({
          id: q.id,
          title: <bdi>{q.prompt}</bdi>,
          description: [
            q.shortLabel,
            q.multiSelect && "Select all that apply",
            !q.required && "Optional",
          ]
            .filter(Boolean)
            .join(" · "),
          options: q.options.map(({ preview, ...o }) => ({
            ...o,
            preview:
              preview && !q.multiSelect ? (
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs">
                  {preview}
                </pre>
              ) : undefined,
          })),
          autoAdvance: false,
          multiple: q.multiSelect,
          allowCustom: q.allowFreeText,
          customPlaceholder: q.options.length
            ? "Other response…"
            : "Your answer…",
        }))}
      />
      <div className="mt-1 flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" onClick={() => void send()}>
          {tr("Stop turn")}
        </Button>
        {current && !current.required && (
          <Button size="sm" variant="ghost" onClick={skip}>
            {last ? tr("Skip and submit") : tr("Skip")}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}
