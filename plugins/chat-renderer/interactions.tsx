import { registerTranslations, useTranslation } from "@inf.codes/i18n";
import {
  type Action,
  type AppState,
  type Dispatch,
  type NetworkView,
  useNetworkView,
} from "@inf.codes/plugin-sdk";
import type { ChatService, Question, Turn } from "@inf.codes/plugin-sdk/chat";
import {
  ApprovalCard,
  type ApprovalCardAnswers,
  type ApprovalCardQuestion,
} from "@inf.codes/ui/agents/approval-card";
import { ToolApproval } from "@inf.codes/ui/agents/tool-approval";
import { Button } from "@inf.codes/ui/components/button";
import { ChatLocale } from "@inf.codes/ui/components/chat-locale";
import { type ReactNode, useEffect, useState } from "react";
import { groupSnapshot } from "../binding";
import { chatIdentity } from "./disclosure";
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

type Accepted = "approved" | "denied" | "answered" | "dismissed";
type Outcome = Accepted | "uncertain" | "failed";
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
  accepted: Accepted,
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
  function send(action: Action, accepted: Accepted) {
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
        className="[&_button]:min-h-11 sm:[&_button]:min-h-9 pointer-coarse:[&_button]:min-h-11"
        title={title}
        tool={<bdi>{permission.tool}</bdi>}
        description={
          <span
            dir="auto"
            className="block max-h-60 overflow-auto overscroll-contain font-mono text-(length:--text-ui) whitespace-pre-wrap [overflow-wrap:anywhere]"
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
  | {
      error: "invalid" | "tooLong" | "tooManyCharacters" | "tooLarge";
      index: number;
    } {
  const entries: [string, Answer][] = [];
  for (const [index, field] of question.questions.entries()) {
    const answer = Object.hasOwn(values, field.id)
      ? values[field.id]
      : undefined;
    const selected = answer?.selected ?? [];
    const freeText = answer?.custom?.trim();
    if (freeText && question.plugin && freeText.length > 4096)
      return { error: "tooManyCharacters", index };
    if (freeText && !question.plugin && encoder.encode(freeText).length > 4096)
      return { error: "tooLong", index } as const;
    const count = selected.length + Number(Boolean(freeText));
    if (
      (field.required && !count) ||
      (!field.multiSelect &&
        (selected.length > 1 || (!question.plugin && count > 1))) ||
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

type QuestionProps = Props & {
  requestKey: string;
  question: Question;
  drafts?: Map<string, QuestionDraft>;
};

interface QuestionDraft {
  nodeId: string;
  chatId: string;
  step: number;
  answers: ApprovalCardAnswers;
}

function questionKey(
  state: NetworkView | undefined,
  nodeId: string,
  chatId: string,
  turnId: string,
  question: Question,
) {
  return JSON.stringify([
    chatIdentity(state, nodeId, chatId).key,
    turnId,
    "question",
    question.plugin?.id,
    question.id,
  ]);
}

// Keep unsent answers in the mounted widget only. Disabling the plugin,
// resolving a question elsewhere or starting a new turn discards its draft.
export function useQuestionDrafts(state: AppState, service?: ChatService) {
  const [drafts] = useState(() => new Map<string, QuestionDraft>());
  useEffect(() => {
    for (const [key, { nodeId, chatId }] of drafts) {
      const node = state.nodes[nodeId];
      if (node && (!node.online || !node.snapshot)) continue;
      const current = service?.turn(state, nodeId, chatId);
      if (
        !current?.question ||
        (current.status !== "waiting" &&
          !(current.question.plugin && current.status === "completed")) ||
        questionKey(state, nodeId, chatId, current.id, current.question) !== key
      )
        drafts.delete(key);
    }
  }, [drafts, service, state]);
  return drafts;
}

interface QuestionExtras {
  dismiss: Action;
  dismissLabel: string;
  otherLabel: string;
  notePlaceholder: string;
  invalid: string;
  preview: (text: string) => ReactNode;
}

function Questions({
  question,
  extras,
  drafts,
  ...props
}: QuestionProps & { extras?: QuestionExtras }) {
  const { t } = useTranslation(namespace);
  const { status, disabled, send } = useSubmission(props);
  const { requestKey, nodeId, chatId } = props;
  const [draft] = useState(() => drafts?.get(requestKey));
  const [step, setStep] = useState(draft?.step ?? 0);
  const [error, setError] = useState<string>();
  // Seed every key, including any provider ID that matches Object.prototype.
  const [answers, setAnswers] = useState<ApprovalCardAnswers>(
    () =>
      draft?.answers ??
      Object.fromEntries(
        question.questions.map((field) => [field.id, { selected: [] }]),
      ),
  );
  useEffect(() => {
    if (!drafts) return;
    drafts.delete(requestKey);
    if (
      status === "answered" ||
      status === "dismissed" ||
      status === "uncertain"
    )
      return;
    if (
      !step &&
      !Object.values(answers).some(
        (answer) => answer.selected.length || answer.custom !== undefined,
      )
    )
      return;
    drafts.set(requestKey, { nodeId, chatId, step, answers });
    if (drafts.size > 32) drafts.delete(drafts.keys().next().value as string);
  }, [drafts, requestKey, nodeId, chatId, step, answers, status]);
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
    options: field.options.map(({ preview, ...option }) => ({
      ...option,
      preview:
        preview && !field.multiSelect ? extras?.preview(preview) : undefined,
    })),
    multiple: field.multiSelect,
    allowCustom: field.allowFreeText,
    otherLabel: extras?.otherLabel,
    notePlaceholder: extras?.notePlaceholder,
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
  const dismiss = extras && (() => send(extras.dismiss, "dismissed"));
  if (status === "dismissed") return null;
  if (!field) {
    return extras ? (
      <div className="space-y-2">
        <p role="alert" className="text-sm">
          {extras.invalid}
        </p>
        <Button
          type="button"
          disabled={disabled}
          variant="outline"
          onClick={dismiss}
        >
          {extras.dismissLabel}
        </Button>
        <Feedback status={status} online={props.online} question />
      </div>
    ) : null;
  }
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
        className="[overflow-wrap:anywhere]"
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
        labels={{
          submit: t("submit"),
          ...(extras && { dismiss: extras.dismissLabel }),
        }}
        onSubmit={submit}
        onDismiss={dismiss}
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

export function QuestionPanel({
  extras,
  ...props
}: Props & { extras?: QuestionExtras; drafts?: Map<string, QuestionDraft> }) {
  const { i18n } = useTranslation(namespace);
  const state = useNetworkView(groupSnapshot);
  const { turn, nodeId, chatId } = props;
  const question = turn.question;
  if (
    !question ||
    question.plugin?.id !== extras?.dismiss.plugin ||
    (turn.status !== "waiting" && !(extras && turn.status === "completed"))
  )
    return null;
  const requestKey = questionKey(state, nodeId, chatId, turn.id, question);
  return (
    <ChatLocale locale={i18n.language}>
      <div data-question-panel="" className="py-1">
        <Questions
          {...props}
          key={requestKey}
          requestKey={requestKey}
          question={question}
          extras={extras}
        />
      </div>
    </ChatLocale>
  );
}

export function Permissions(props: Props) {
  const state = useNetworkView(groupSnapshot);
  const { turn, nodeId, chatId } = props;
  if (turn.status !== "waiting") return null;
  const chat = chatIdentity(state, nodeId, chatId);
  return (
    <>
      {turn.permissions.map((permission) => {
        const requestKey = JSON.stringify([
          chat.key,
          turn.id,
          "permission",
          permission.id,
        ]);
        return (
          <Decision
            {...props}
            key={requestKey}
            requestKey={requestKey}
            permission={permission}
          />
        );
      })}
    </>
  );
}
