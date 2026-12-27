import { registerTranslations, useTranslation } from "@inf.codes/i18n";
import type { Action, Dispatch } from "@inf.codes/plugin-sdk";
import type { ChatService, Question, Turn } from "@inf.codes/plugin-sdk/chat";
import {
  ApprovalCard,
  type ApprovalCardAnswers,
  type ApprovalCardQuestion,
} from "@inf.codes/ui/agents/approval-card";
import { ToolApproval } from "@inf.codes/ui/agents/tool-approval";
import { Button } from "@inf.codes/ui/components/button";
import { useEffect, useState } from "react";
import en from "./locales/interactions.en.json";
import ru from "./locales/interactions.ru.json";

const namespace = "chat-interactions";
registerTranslations(namespace, { en, ru });

interface Props {
  action: ChatService["action"];
  turn: Turn;
  nodeId: string;
  chatId: string;
  online: boolean;
  dispatch: Dispatch;
}

type Outcome = "approved" | "denied" | "answered" | "uncertain" | "failed";
type Status = "ready" | "sending" | Outcome;
type Request = Pick<Props, "dispatch" | "nodeId" | "online"> & {
  requestKey: string;
};

// A navigation back to the same chat must not send a second decision while
// the first is in flight or has an unknown outcome. Keep no answer content.
const requests = new WeakMap<Dispatch, Map<string, Promise<Outcome>>>();

export function submitInteraction(
  { dispatch, nodeId, requestKey, online }: Request,
  action: Action,
  accepted: "approved" | "denied" | "answered",
): Promise<Outcome> {
  if (!online) return Promise.resolve("failed");
  const entries = requests.get(dispatch) ?? new Map<string, Promise<Outcome>>();
  requests.set(dispatch, entries);
  const existing = entries.get(requestKey);
  if (existing) return existing;
  const result = Promise.resolve().then(async (): Promise<Outcome> => {
    try {
      return (await dispatch(nodeId, action)) === true ? accepted : "uncertain";
    } catch (reason) {
      return reason === "outcome_unknown" ||
        (reason instanceof Error && reason.message === "outcome_unknown")
        ? "uncertain"
        : "failed";
    }
  });
  entries.set(requestKey, result);
  void result.then((status) => {
    if (status !== "uncertain") entries.delete(requestKey);
  });
  return result;
}

function useSubmission(request: Request) {
  const { dispatch, requestKey, online } = request;
  const [pending] = useState(() => requests.get(dispatch)?.get(requestKey));
  const [status, setStatus] = useState<Status>(pending ? "sending" : "ready");
  useEffect(() => {
    if (pending) void pending.then(setStatus);
  }, [pending]);
  const disabled = !online || (status !== "ready" && status !== "failed");
  function send(action: Action, accepted: "approved" | "denied" | "answered") {
    if (disabled) return;
    setStatus("sending");
    void submitInteraction(request, action, accepted).then(setStatus);
  }
  return { status, disabled, send };
}

function Feedback({
  status,
  online,
  question,
}: {
  status: Status;
  online: boolean;
  question?: boolean;
}) {
  const { t } = useTranslation("chat-renderer");
  const { t: labels } = useTranslation(namespace);
  if (status === "uncertain" || status === "failed") {
    const detail = question ? labels("answerFailed") : t("respondFailed");
    return (
      <p role="alert" className="mt-2 text-xs">
        {status === "uncertain" ? t("uncertain") : detail}
      </p>
    );
  }
  if (!online)
    return (
      <p role="status" className="mt-2 text-xs text-muted-foreground">
        {t("notConnected")}
      </p>
    );
  return null;
}

function Decision({
  permission,
  ...props
}: Props & { requestKey: string; permission: Turn["permissions"][number] }) {
  const { t } = useTranslation("chat-renderer");
  const { t: labels } = useTranslation(namespace);
  const { status, disabled, send } = useSubmission(props);
  const title = t("permission", { tool: permission.tool });
  const decide = (allow: boolean) =>
    send(
      props.action("respond", {
        id: props.chatId,
        turnId: props.turn.id,
        permissionId: permission.id,
        allow,
      }),
      allow ? "approved" : "denied",
    );
  const approvalStatus =
    status === "sending"
      ? "approving"
      : status === "approved" || status === "denied"
        ? status
        : status === "uncertain"
          ? "error"
          : "pending";
  return (
    <fieldset disabled={disabled} aria-label={title} className="min-w-0">
      <ToolApproval
        className="[&_button]:min-h-10 sm:[&_button]:min-h-8"
        title={title}
        tool={<bdi>{permission.tool}</bdi>}
        description={
          <span
            dir="auto"
            className="block max-h-60 overflow-auto overscroll-contain font-mono text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {permission.description}
          </span>
        }
        labels={{
          allowOnce: t("allow"),
          deny: t("deny"),
          approving: labels("sending"),
          error: labels("unknown"),
        }}
        status={approvalStatus}
        onApprove={() => decide(true)}
        onDeny={() => decide(false)}
      />
      <Feedback status={status} online={props.online} />
    </fieldset>
  );
}

const encoder = new TextEncoder();
type Answer = { selected: string[]; freeText?: string };

export function answerAction(
  chatId: string,
  turnId: string,
  question: Question,
  values: ApprovalCardAnswers,
  build: ChatService["action"],
):
  | { action: Action }
  | { error: "invalid" | "tooLong" | "tooLarge"; index: number } {
  const entries: [string, Answer][] = [];
  for (const [index, field] of question.questions.entries()) {
    const answer = Object.hasOwn(values, field.id)
      ? values[field.id]
      : undefined;
    const selected = answer?.selected ?? [];
    const freeText = answer?.custom?.trim();
    if (freeText && encoder.encode(freeText).length > 4096)
      return { error: "tooLong", index } as const;
    const count = selected.length + Number(Boolean(freeText));
    if (
      (field.required && !count) ||
      (!field.multiSelect && count > 1) ||
      (freeText && !field.allowFreeText) ||
      new Set(selected).size !== selected.length ||
      selected.some(
        (value) => !field.options.some((option) => option.value === value),
      )
    ) {
      return { error: "invalid", index } as const;
    }
    if (count)
      entries.push([field.id, { selected, ...(freeText && { freeText }) }]);
  }
  const answers = Object.fromEntries(entries);
  if (encoder.encode(JSON.stringify(answers)).length > 32 * 1024)
    return { error: "tooLarge", index: 0 } as const;
  return {
    action: build("answer", {
      id: chatId,
      turnId,
      questionId: question.id,
      answers,
    }),
  };
}

function Questions({
  question,
  ...props
}: Props & { requestKey: string; question: Question }) {
  const { t } = useTranslation(namespace);
  const { status, disabled, send } = useSubmission(props);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string>();
  // Seed every key, including any provider ID that matches Object.prototype.
  const [answers, setAnswers] = useState<ApprovalCardAnswers>(() =>
    Object.fromEntries(
      question.questions.map((field) => [field.id, { selected: [] }]),
    ),
  );
  const fields: ApprovalCardQuestion[] = question.questions.map((field) => ({
    id: field.id,
    title: <bdi>{field.prompt}</bdi>,
    description: [
      field.shortLabel,
      field.multiSelect && t("multiple"),
      !field.required && t("optional"),
    ]
      .filter(Boolean)
      .join(" · "),
    options: field.options,
    multiple: field.multiSelect,
    allowCustom: field.allowFreeText,
    customPlaceholder: t(field.options.length ? "custom" : "answer"),
    autoAdvance: false,
  }));
  function submit(values: ApprovalCardAnswers) {
    if (disabled) return;
    const reply = answerAction(
      props.chatId,
      props.turn.id,
      question,
      values,
      props.action,
    );
    if ("error" in reply) {
      setError(t(reply.error));
      setStep(reply.index);
      return;
    }
    setError(undefined);
    send(reply.action, "answered");
  }
  const field = question.questions[step];
  const last = step === fields.length - 1;
  function skip() {
    if (disabled || field.required) return;
    const next = { ...answers, [field.id]: { selected: [] } };
    setAnswers(next);
    setError(undefined);
    if (last) submit(next);
    else setStep(step + 1);
  }
  return (
    <fieldset
      className="min-w-0"
      disabled={disabled}
      aria-label={[t("questions"), field.prompt].join(" · ")}
    >
      <ApprovalCard
        className="rounded-2xl border border-border/60 bg-background [overflow-wrap:anywhere]"
        status={
          status === "sending"
            ? "submitting"
            : status === "answered"
              ? "answered"
              : "pending"
        }
        step={step}
        onStepChange={(index) => {
          if (!disabled) {
            setStep(index);
            setError(undefined);
          }
        }}
        questions={fields}
        answers={answers}
        onAnswersChange={(next) => {
          if (!disabled) {
            setAnswers(next);
            setError(undefined);
          }
        }}
        labels={{ submit: t("submit") }}
        onSubmit={submit}
      />
      {!field.required && status !== "answered" && (
        <Button
          type="button"
          className="mt-1 h-10 sm:h-8"
          variant="ghost"
          size="sm"
          onClick={skip}
        >
          {t(last ? "skipAndSubmit" : "skip")}
        </Button>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs">
          {error}
        </p>
      )}
      <Feedback status={status} online={props.online} question />
    </fieldset>
  );
}

export function Interactions(props: Props) {
  const { turn, nodeId, chatId } = props;
  if (turn.status !== "waiting") return null;
  const key = (kind: string, id: string) =>
    JSON.stringify([nodeId, chatId, turn.id, kind, id]);
  const request = turn.question && key("question", turn.question.id);
  return (
    <>
      {turn.permissions.map((permission) => {
        const requestKey = key("permission", permission.id);
        return (
          <Decision
            {...props}
            key={requestKey}
            requestKey={requestKey}
            permission={permission}
          />
        );
      })}
      {turn.question && request && (
        <Questions
          {...props}
          key={request}
          requestKey={request}
          question={turn.question}
        />
      )}
    </>
  );
}
