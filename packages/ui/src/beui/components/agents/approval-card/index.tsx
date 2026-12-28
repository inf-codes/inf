"use client";

// beui.dev/components/agents/chat-app

import { motion } from "motion/react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleHelp,
  LoaderCircle,
  MessageSquareText,
  X,
} from "../../../../components/icons";
import { useReducedMotion } from "../../../../hooks/use-reduced-motion";
import { cn } from "../../../../lib/utils";
import { SPRING_SWAP } from "../../../lib/ease";
import { useMessages } from "../../../lib/i18n";
import { ActionSwapRollText } from "../../motion/action-swap-roll";
import { Button } from "../../motion/button";
import { Checkbox } from "../../motion/checkbox";
import { Input } from "../../motion/input";
import { RadioGroup, RadioGroupItem } from "../../motion/radio";
import { Tooltip } from "../../motion/tooltip";
import { IconSwap } from "../icon-swap";
import { type ApprovalCardMessages, approvalCardMessages } from "./messages";
import type {
  ApprovalCardAnswer,
  ApprovalCardAnswers,
  ApprovalCardProps,
  ApprovalCardQuestion,
  ApprovalCardStatus,
} from "./types";

export { type ApprovalCardMessages, approvalCardMessages } from "./messages";
export type {
  ApprovalCardAnswer,
  ApprovalCardAnswers,
  ApprovalCardOption,
  ApprovalCardProps,
  ApprovalCardQuestion,
  ApprovalCardStatus,
} from "./types";

const EMPTY_ANSWER: ApprovalCardAnswer = { selected: [], custom: "" };

const STATUS_MESSAGE = {
  pending: "inputRequired",
  submitting: "submitting",
  approved: "approved",
  rejected: "rejected",
  "changes-requested": "changesRequested",
  answered: "answered",
} as const satisfies Record<ApprovalCardStatus, keyof ApprovalCardMessages>;

function getStatusClass(status: ApprovalCardStatus) {
  if (status === "approved" || status === "answered") {
    return "text-foreground";
  }
  if (status === "rejected") return "text-foreground";
  if (status === "changes-requested") {
    return "text-foreground";
  }
  return "text-muted-foreground";
}

function getStatusBadgeClass(status: ApprovalCardStatus) {
  if (status === "pending" || status === "changes-requested") {
    return "border-foreground/30 bg-foreground/10 text-foreground";
  }
  if (status === "submitting") {
    return "border-foreground/30 bg-foreground/10 text-foreground";
  }
  if (status === "approved" || status === "answered") {
    return "border-foreground/30 bg-foreground/10 text-foreground";
  }
  return "border-foreground/30 bg-foreground/10 text-foreground";
}

function isAnswered(answer: ApprovalCardAnswer) {
  return answer.selected.length > 0 || Boolean(answer.custom?.trim());
}

function QuestionOptions({
  optionPrefix,
  question,
  answer,
  disabled,
  placeholder,
  onChange,
  onSingleSelect,
}: {
  optionPrefix: string;
  question: ApprovalCardQuestion;
  answer: ApprovalCardAnswer;
  disabled: boolean;
  placeholder: string;
  onChange: (answer: ApprovalCardAnswer) => void;
  onSingleSelect?: () => void;
}) {
  const custom = answer.custom ?? "";
  const other =
    question.otherLabel &&
    !answer.selected.length &&
    answer.custom !== undefined;
  const showCustom =
    question.allowCustom &&
    (!question.otherLabel ||
      question.multiple ||
      other ||
      answer.selected.length > 0);
  const inputLabel =
    answer.selected.length && question.notePlaceholder
      ? question.notePlaceholder
      : (question.customPlaceholder ?? placeholder);

  return (
    <div className="mt-3">
      {question.options?.length ? (
        question.multiple ? (
          <div className="grid gap-0.5">
            {question.options.map((option, index) => (
              <Checkbox
                key={option.value}
                id={`${optionPrefix}-${index}`}
                checked={answer.selected.includes(option.value)}
                disabled={disabled || option.disabled}
                label={option.label}
                description={option.description}
                onCheckedChange={(checked) =>
                  onChange({
                    ...answer,
                    selected: checked
                      ? [...answer.selected, option.value]
                      : answer.selected.filter(
                          (value) => value !== option.value,
                        ),
                  })
                }
                className="min-h-11 scroll-my-1 rounded-xl px-2 py-1.5 transition-colors has-aria-checked:bg-selection"
              />
            ))}
          </div>
        ) : (
          <RadioGroup
            value={answer.selected[0] ?? (other ? "__other__" : "")}
            onValueChange={(value) => {
              if (question.otherLabel && value === "__other__") {
                onChange({ selected: [], custom });
                return;
              }
              onChange({
                selected: [value],
                custom: question.otherLabel ? custom : "",
              });
              onSingleSelect?.();
            }}
            className="gap-0.5"
          >
            {question.options.map((option, index) => (
              <Fragment key={option.value}>
                <RadioGroupItem
                  id={`${optionPrefix}-${index}`}
                  value={option.value}
                  label={option.label}
                  description={option.description}
                  disabled={disabled || option.disabled}
                  className="min-h-11 scroll-my-1 rounded-xl px-2 py-1.5 transition-colors has-aria-checked:bg-selection"
                />
                {answer.selected[0] === option.value && option.preview}
              </Fragment>
            ))}
            {question.otherLabel && (
              <RadioGroupItem
                value="__other__"
                label={question.otherLabel}
                disabled={disabled}
                className="min-h-11 scroll-my-1 rounded-xl px-2 py-1.5 transition-colors has-aria-checked:bg-selection"
              />
            )}
          </RadioGroup>
        )
      ) : null}

      {showCustom ? (
        <Input
          value={custom}
          disabled={disabled}
          aria-label={inputLabel}
          placeholder={inputLabel}
          onChange={(value) =>
            onChange({
              selected:
                question.multiple || question.otherLabel ? answer.selected : [],
              custom: value,
            })
          }
          className={cn("p-0.5", question.options?.length && "mt-1.5")}
          classNames={{
            field: "h-11 rounded-xl border border-input bg-background",
            input:
              "px-3 text-(length:--text-ui) placeholder:text-muted-foreground",
          }}
        />
      ) : null}
    </div>
  );
}

function ProgressDots({
  current,
  ids,
  label,
}: {
  current: number;
  ids: string[];
  label: string;
}) {
  const reduce = useReducedMotion();
  return (
    <span className="flex min-w-0 gap-1.5 max-sm:sr-only">
      <span className="sr-only">{label}</span>
      {ids.map((id, index) => (
        <motion.span
          key={id}
          aria-hidden="true"
          initial={{
            scale: reduce || index === current ? 1 : 0.75,
            opacity: index <= current ? 1 : 0.35,
          }}
          animate={{
            scale: reduce || index === current ? 1 : 0.75,
            opacity: index <= current ? 1 : 0.35,
          }}
          transition={SPRING_SWAP}
          className="size-1.5 rounded-full bg-foreground"
        />
      ))}
    </span>
  );
}

export function ApprovalCard({
  title,
  description,
  children,
  questions = [],
  status = "pending",
  answers,
  defaultAnswers = {},
  onAnswersChange,
  step,
  defaultStep = 0,
  onStepChange,
  onSubmit,
  onApprove,
  onReject,
  onRequestChanges,
  onDismiss,
  approveLabel,
  submitLabel,
  result,
  labels,
  className,
}: ApprovalCardProps) {
  const t = useMessages("approvalCard", approvalCardMessages, labels);
  const [internalAnswers, setInternalAnswers] =
    useState<ApprovalCardAnswers>(defaultAnswers);
  const [internalStep, setInternalStep] = useState(defaultStep);
  const autoAdvanceTimer = useRef<number | undefined>(undefined);
  const currentAnswers = answers ?? internalAnswers;
  const currentStep = Math.min(
    Math.max(0, step ?? internalStep),
    Math.max(0, questions.length - 1),
  );
  const question = questions[currentStep];
  const questionMode = questions.length > 0;
  const multipleQuestions = questions.length > 1;
  const pending = status === "pending";
  const busy = status === "submitting";
  const interactive = pending || busy;
  const currentAnswer = question
    ? (currentAnswers[question.id] ?? EMPTY_ANSWER)
    : EMPTY_ANSWER;
  const displayTitle = question?.title ?? title ?? t("title");
  const titleKey = question?.id ?? String(status);
  const statusLabel = t(STATUS_MESSAGE[status]);
  const card = useRef<HTMLDivElement>(null);
  const optionPrefix = useId();
  // Checkboxes append to the answer in selection order, independent of
  // document order. On a short screen the first check can be pages away.
  const selectedIndex = question?.options?.findIndex(
    (option) => option.value === currentAnswer.selected.at(-1),
  );
  const lastChoice = useCallback(() => {
    if (selectedIndex === undefined || selectedIndex < 0) return null;
    return document
      .getElementById(`${optionPrefix}-${selectedIndex}`)
      ?.closest("label");
  }, [optionPrefix, selectedIndex]);
  const previous = useRef(titleKey);
  useLayoutEffect(() => {
    if (previous.current === titleKey) return;
    previous.current = titleKey;
    const choice = lastChoice();
    (choice ?? card.current)?.scrollIntoView({
      block: choice ? "nearest" : "start",
      behavior: "instant",
    });
  }, [titleKey, lastChoice]);

  const clearAutoAdvance = useCallback(() => {
    if (autoAdvanceTimer.current === undefined) return;
    window.clearTimeout(autoAdvanceTimer.current);
    autoAdvanceTimer.current = undefined;
  }, []);

  useEffect(() => clearAutoAdvance, [clearAutoAdvance]);

  const setAnswers = useCallback(
    (next: ApprovalCardAnswers) => {
      if (answers === undefined) setInternalAnswers(next);
      onAnswersChange?.(next);
    },
    [answers, onAnswersChange],
  );

  const setStep = (next: number) => {
    clearAutoAdvance();
    if (step === undefined) setInternalStep(next);
    onStepChange?.(next);
  };

  // Two answers set in one batch would otherwise both spread the answers
  // from this render, and the second would drop the first.
  const answersRef = useRef(currentAnswers);
  useLayoutEffect(() => {
    answersRef.current = currentAnswers;
  });
  const updateCurrentAnswer = (next: ApprovalCardAnswer) => {
    if (!question) return;
    const merged = { ...answersRef.current, [question.id]: next };
    answersRef.current = merged;
    setAnswers(merged);
  };

  const continueQuestion = () => {
    if (currentStep < questions.length - 1) {
      setStep(currentStep + 1);
      return;
    }
    onSubmit?.(currentAnswers);
  };

  const queueAutoAdvance = () => {
    if (
      !question ||
      question.multiple ||
      question.autoAdvance === false ||
      currentStep >= questions.length - 1 ||
      busy
    ) {
      return;
    }

    clearAutoAdvance();
    const queuedFor = question.id;
    autoAdvanceTimer.current = window.setTimeout(() => {
      autoAdvanceTimer.current = undefined;
      // Read the card as it is now: the question may have changed, or the
      // card may no longer be waiting for an answer.
      const now = latest.current;
      if (!now.pending || now.questionId !== queuedFor) return;
      if (now.currentStep >= now.questionCount - 1) return;
      now.setStep(now.currentStep + 1);
    }, 240);
  };
  const latest = useRef({
    pending,
    questionId: question?.id,
    currentStep,
    questionCount: questions.length,
    setStep,
  });
  useLayoutEffect(() => {
    latest.current = {
      pending,
      questionId: question?.id,
      currentStep,
      questionCount: questions.length,
      setStep,
    };
  });

  return (
    <div
      ref={card}
      data-state={status}
      aria-busy={busy}
      className={cn("w-full rounded-2xl bg-card text-sm", className)}
    >
      <div className="flex items-start gap-3 p-3 sm:p-4">
        <span
          aria-hidden="true"
          className={cn(
            "grid size-5 shrink-0 place-items-center text-muted-foreground",
            questionMode && "max-sm:hidden",
            getStatusClass(status),
          )}
        >
          <IconSwap id={busy ? "busy" : interactive ? "ask" : status}>
            {busy ? (
              <LoaderCircle className="size-4 motion-safe:animate-spin" />
            ) : interactive ? (
              questionMode ? (
                <CircleHelp className="size-4" />
              ) : (
                <MessageSquareText className="size-4" />
              )
            ) : status === "rejected" ? (
              <X className="size-4" />
            ) : (
              <Check className="size-4" />
            )}
          </IconSwap>
        </span>

        <div className="relative min-w-0 flex-1">
          <div className="flex min-w-0 items-start gap-3">
            <h3 className="min-w-0 flex-1 ui-heading">
              {questionMode ? (
                displayTitle
              ) : (
                <ActionSwapRollText value={titleKey}>
                  {displayTitle}
                </ActionSwapRollText>
              )}
            </h3>
            {questionMode && interactive ? (
              multipleQuestions ? (
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {t("stepCount", {
                    current: currentStep + 1,
                    total: questions.length,
                  })}
                </span>
              ) : null
            ) : (
              <span
                className={cn(
                  "shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                  getStatusBadgeClass(status),
                )}
              >
                <ActionSwapRollText value={status}>
                  {statusLabel}
                </ActionSwapRollText>
              </span>
            )}
            {onDismiss ? (
              <Tooltip content={t("dismiss")} side="top">
                <button
                  type="button"
                  aria-label={t("dismiss")}
                  onClick={onDismiss}
                  className="-m-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:-m-1.5 sm:size-8 pointer-coarse:size-11"
                >
                  <X className="size-4" />
                </button>
              </Tooltip>
            ) : null}
          </div>

          {interactive ? (
            questionMode && question ? (
              <div key={question.id} className="ui-reveal">
                {question.description ? (
                  <p className="mt-1 leading-5 text-muted-foreground">
                    {question.description}
                  </p>
                ) : null}
                <QuestionOptions
                  optionPrefix={optionPrefix}
                  question={question}
                  answer={currentAnswer}
                  disabled={busy}
                  placeholder={t("customPlaceholder")}
                  onChange={updateCurrentAnswer}
                  onSingleSelect={queueAutoAdvance}
                />
              </div>
            ) : (
              <div>
                {description ? (
                  <p className="mt-1 leading-5 text-muted-foreground">
                    {description}
                  </p>
                ) : null}
                {children ? <div className="mt-3">{children}</div> : null}
              </div>
            )
          ) : (
            <p
              className="ui-reveal mt-1 text-sm text-muted-foreground"
              role="status"
            >
              {result ?? statusLabel}
            </p>
          )}
        </div>
      </div>
      {/* Only the host scrolls. A second viewport can hide the sticky
          controls when the available height shrinks for the keyboard. */}
      {interactive &&
        (questionMode ? (
          <div
            data-question-actions=""
            className="sticky bottom-0 flex items-center gap-2 rounded-b-2xl bg-card px-3 py-1.5 sm:px-4 sm:py-2"
          >
            {multipleQuestions ? (
              <>
                <Tooltip content={t("previousQuestion")} side="top">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("previousQuestion")}
                    disabled={busy || currentStep === 0}
                    onClick={() => setStep(currentStep - 1)}
                    className="size-11 shrink-0 rounded-xl sm:size-9 pointer-coarse:size-11"
                  >
                    <ArrowLeft className="size-4" />
                  </Button>
                </Tooltip>
                <ProgressDots
                  current={currentStep}
                  ids={questions.map((item) => item.id)}
                  label={t("questionProgress", {
                    current: currentStep + 1,
                    total: questions.length,
                  })}
                />
              </>
            ) : null}
            <Tooltip
              // The last step's button carries its own text label.
              content={
                currentStep === questions.length - 1 ? null : t("nextQuestion")
              }
              side="top"
            >
              <Button
                size={currentStep === questions.length - 1 ? "sm" : "icon"}
                aria-label={
                  currentStep === questions.length - 1
                    ? t("submit")
                    : t("nextQuestion")
                }
                disabled={busy || !isAnswered(currentAnswer)}
                onKeyDown={(event) => {
                  if (event.repeat && event.key === "Enter")
                    event.preventDefault();
                }}
                onClick={continueQuestion}
                onFocus={(event) => {
                  if (!event.currentTarget.matches(":focus-visible")) return;
                  // Restore the selection as Tab leaves the free-text field.
                  lastChoice()?.scrollIntoView({
                    block: "nearest",
                    behavior: "instant",
                  });
                }}
                className="ml-auto h-auto min-h-11 min-w-11 rounded-xl px-3 py-2 text-(length:--text-ui) whitespace-normal sm:min-h-9 pointer-coarse:min-h-11"
              >
                {busy ? (
                  <LoaderCircle className="size-4 motion-safe:animate-spin" />
                ) : currentStep === questions.length - 1 ? (
                  <>
                    {submitLabel ?? t("submit")}
                    <ArrowRight className="size-3.5" />
                  </>
                ) : (
                  <ArrowRight className="size-4" />
                )}
              </Button>
            </Tooltip>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 px-4 pb-4">
            <Button
              size="sm"
              disabled={busy}
              onClick={onApprove}
              className="rounded-lg"
            >
              {approveLabel ?? t("approve")}
            </Button>
            {onRequestChanges ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={onRequestChanges}
                className="rounded-lg"
              >
                {t("requestChanges")}
              </Button>
            ) : null}
            {onReject ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={onReject}
                className="rounded-lg text-muted-foreground hover:text-foreground dark:hover:text-foreground"
              >
                {t("reject")}
              </Button>
            ) : null}
          </div>
        ))}
    </div>
  );
}
