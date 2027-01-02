import retry from "@iconify-icons/ph/arrow-counter-clockwise";
import fork from "@iconify-icons/ph/git-fork";
import quote from "@iconify-icons/ph/quotes";
import { ThinkingShimmer } from "@inf.codes/ui/agents/loading-states/thinking-shimmer";
import {
  MessageBubble,
  MessageBubbleContent,
  MessageContent,
  MessageHeader,
  Message as MessageRow,
} from "@inf.codes/ui/agents/message";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { Button } from "@inf.codes/ui/components/button";
import { ChevronDown } from "@inf.codes/ui/components/icons";
import {
  type Chat,
  errorMessage,
  type Message,
  type Selection,
  Slot,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Action, Copy, compose, quoteText } from "./actions";
import { ActivityLog, ActivityWidgets, citationSources } from "./activity";
import { AnnotatedText, Files, loadDraftFiles } from "./attachments";
import { useDisclosure } from "./disclosure";
import { describeFailure } from "./failure";
import type { Delivery } from "./history";
import { ControlMessage, Forward, Incoming } from "./incoming";
import { Markdown } from "./markdown";
import { ReplyMarkdown } from "./reply";
import { Retry } from "./retry";
import { visualBlocks } from "./visuals";

// A legacy provider may have displayed a redacted fallback as its final line.
// Only offer it to passive preview renderers. History is never a tool call.
function replyPreview(text: string) {
  if (!text.includes(" [redacted] {")) return;
  const end = text.trimEnd();
  const start = end.lastIndexOf("\n") + 1;
  if (end.length - start > 24 * 1024) return;
  const line = end.slice(start);
  const match = /^(PROPOSE_[A-Z0-9_]{1,56}) \[redacted\] (\{.*\})$/.exec(line);
  if (!match) return;
  const body = end.slice(0, start).trimEnd();
  if (/^[\t ]*(?:```|~~~)/m.test(body)) return;
  try {
    return { body, line, tag: match[1], data: JSON.parse(match[2]) };
  } catch {
    return;
  }
}

function Failure({ turn }: { turn: Turn }) {
  const labels = useI18n("errors");
  const { title, hint } = describeFailure(turn.error, labels);
  const { open, onOpenChange } = useDisclosure(turn, "failure", ["details"]);
  const id = useId();
  const details =
    turn.error?.trim() && turn.error !== title ? turn.error : null;
  return (
    <div className="min-w-0 wrap-anywhere">
      <div role="alert" className="space-y-1">
        <p dir="auto" className="font-medium text-danger">
          {title}
        </p>
        {hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
      </div>
      {details && (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={id}
            className="-ml-2 mt-1 h-10 gap-1 px-2 text-xs font-normal text-dim md:pointer-fine:h-7"
            onClick={() => onOpenChange(!open)}
          >
            {labels.t("details")}
            <ChevronDown
              aria-hidden="true"
              className={open ? "size-3.5 rotate-180" : "size-3.5"}
            />
          </Button>
          <div id={id} hidden={!open}>
            {open && (
              <div className="mt-1 flex items-start gap-2 rounded-lg bg-muted px-2 py-1">
                <pre
                  dir="auto"
                  className="my-1 max-h-48 min-w-0 flex-1 overflow-auto wrap-anywhere whitespace-pre-wrap font-mono text-xs"
                >
                  {details}
                </pre>
                <Copy text={details} label={labels.t("copy")} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function Status({ turn }: { turn: Turn }) {
  const { t: tr } = useI18n("ui");
  switch (turn.status) {
    case "failed":
      return <Failure turn={turn} />;
    case "cancelled":
      return <p className="text-[13px] text-dim">{tr("Stopped")}</p>;
    case "interrupted":
      return (
        <p className="text-[13px] text-dim">
          {tr("Interrupted. No messages were resent.")}
        </p>
      );
    case "running":
      return (
        <p
          className="flex items-center gap-2 text-[13px] text-dim"
          role="status"
        >
          <ThinkingShimmer>{tr("Running…")}</ThinkingShimmer>
        </p>
      );
    case "waiting_for_input":
      if (turn.questions?.length) return null;
      return (
        <p
          role="status"
          className="select-text whitespace-pre-wrap rounded-xl border border-border px-3 py-2 font-[550]"
        >
          {turn.question || tr("Waiting for your reply")}
        </p>
      );
    case "completed":
      return null;
  }
}

type Context = {
  turn: Turn;
  chat: Chat;
  openChat: Selection["openChat"];
  canForward: boolean;
};
function Actions({
  message,
  initial,
  latest,
  allowFork,
  canForward,
  turn,
  chat,
  openChat,
}: {
  message: Message;
  initial?: boolean;
  allowFork: boolean;
  latest: boolean;
} & Context) {
  const { t: tr } = useI18n("ui");
  const { plugin, query } = useCore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef<string>(undefined);
  const current = useRef(false);
  const transfer = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    current.current = !chat.archived;
    return () => {
      current.current = false;
      transfer.current?.abort();
    };
  }, [chat.archived]);
  const mine = message.role === "user";
  async function run(action: () => Promise<void>) {
    if (busy || !current.current) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function branch() {
    operation.current ??=
      crypto.randomUUID?.() ??
      crypto.getRandomValues(new Uint32Array(4)).join("-");
    const next = await plugin<Chat>("inf.conversation", "fork", {
      chatId: chat.id,
      turnId: turn.id,
      operationId: operation.current,
    });
    if (current.current) openChat(next.id);
    operation.current = undefined;
  }
  async function editDraft() {
    const controller = new AbortController();
    transfer.current = controller;
    const files =
      mine && initial && turn.attachments?.length
        ? await loadDraftFiles(query, turn, controller.signal)
        : undefined;
    if (!current.current || controller.signal.aborted) return;
    const text = mine ? message.text : quoteText(message.text);
    compose(chat.id, text, files);
  }
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-0.5">
        {mine && <Copy text={message.text} label={tr("Copy prompt")} />}
        {!chat.archived && (
          <>
            {turn.status === "completed" && allowFork && (
              <Action
                glyph={fork}
                label={tr("Fork chat from here")}
                className={
                  "size-7 max-[721px]:size-7 " + (latest ? "" : "chat-extra")
                }
                onClick={() => run(branch)}
                disabled={busy}
              />
            )}
            <div className="chat-extra flex flex-wrap items-center gap-0.5">
              {turn.status !== "waiting_for_input" && (
                <Action
                  glyph={mine ? retry : quote}
                  label={
                    mine ? tr("Retry in composer") : tr("Quote in composer")
                  }
                  className="size-7 max-[721px]:size-7"
                  onClick={() => run(editDraft)}
                  disabled={busy}
                />
              )}
              {canForward && <Forward message={message} openChat={openChat} />}
              <Slot
                name="chat.message.actions/v1"
                context={{ message, turn }}
              />
            </div>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="max-w-60 text-[12px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function TurnRow({
  turn,
  delivery,
  chat,
  openChat,
  messages,
  provider,
  canForward,
  openSource,
  index,
  firstReply,
  last,
  latest,
  animate,
  anchorToggle,
}: {
  messages: Message[];
  delivery?: Delivery;
  provider: string;
  openSource: (origin: NonNullable<Turn["origin"]>) => void;
  index: number;
  firstReply: boolean;
  last: boolean;
  latest: boolean;
  animate: boolean;
  anchorToggle: (trigger: HTMLButtonElement) => void;
} & Context) {
  const { t: tr, locale } = useI18n("ui");
  const message = messages[index];
  const shared = { chat, turn, openChat, canForward };
  const sourceState = useDisclosure(turn, "sources", ["main"]);
  const { error, state } = useCore();
  const answer =
    message?.role === "assistant" &&
    !turn.origin &&
    message.chatId === chat.id &&
    message.turnId === turn.id &&
    (message.text.includes("inline-vis") ||
      message.text.includes("visualize")) &&
    state?.plugins.some(
      (item) => item.id === "inf.inline-vis" && item.enabled !== false,
    )
      ? message.text
      : undefined;
  const visuals = useMemo(() => {
    if (!answer) return;
    const blocks = visualBlocks(answer, turn.status);
    if (blocks.length)
      return {
        blocks,
        chatId: chat.id,
        turnId: turn.id,
        archived: chat.archived,
      };
  }, [answer, chat.id, chat.archived, turn.id, turn.status]);
  if (delivery && index === 0 && message)
    return (
      <ControlMessage
        delivery={delivery}
        message={message}
        openChat={openChat}
      />
    );
  if (turn.origin && message)
    return (
      <Incoming
        message={message}
        origin={turn.origin}
        canForward={canForward}
        openChat={openChat}
        openSource={openSource}
        anchorToggle={anchorToggle}
      />
    );
  if (message?.role === "user") {
    return (
      <MessageRow
        from="user"
        animateIn={animate}
        className="relative wrap-anywhere"
      >
        <MessageContent>
          {index === 0 && (
            <Files turn={turn} archived={chat.archived} output={false} />
          )}
          {message.text && (
            <MessageBubble variant="soft" animateIn={false}>
              <MessageBubbleContent
                dir="auto"
                className="rounded-ee-md select-text whitespace-pre-wrap max-sm:max-w-full"
              >
                <AnnotatedText
                  text={message.text}
                  attachments={index === 0 ? turn.attachments : undefined}
                />
              </MessageBubbleContent>
            </MessageBubble>
          )}
          <div className="chat-prompt-actions">
            <Actions
              {...shared}
              message={message}
              initial={index === 0}
              latest={latest}
              allowFork={last}
            />
          </div>
        </MessageContent>
      </MessageRow>
    );
  }
  const text = message?.text ?? "";
  const preview =
    message?.role === "assistant" && turn.status === "completed"
      ? replyPreview(text)
      : undefined;
  const body = preview?.body ?? text;
  const busy = turn.status === "running" || turn.status === "waiting_for_input";
  const sources = firstReply
    ? citationSources((turn.activities ?? []).filter((item) => !item.agentId))
    : [];
  const status = busy
    ? "streaming"
    : turn.status === "failed" || turn.status === "interrupted"
      ? "error"
      : "complete";
  const usage = turn.usage;
  const tokens =
    last &&
    usage &&
    [
      usage.input !== undefined
        ? tr("{value} input", { value: usage.input })
        : null,
      usage.output !== undefined
        ? tr("{value} output", { value: usage.output })
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  const footer = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground @max-[30rem]/editor-pane:flex-1 @max-[30rem]/editor-pane:px-0">
      {tokens && (
        <span className="tabular-nums @max-[30rem]/editor-pane:order-last @max-[30rem]/editor-pane:ms-auto">
          <span className="@max-[30rem]/editor-pane:sr-only">
            {tokens} {tr("tokens")}
          </span>
          <span
            data-compact-usage=""
            aria-hidden="true"
            className="hidden @max-[30rem]/editor-pane:inline"
          >
            {[
              usage.input !== undefined &&
                tr("In {value}", { value: usage.input }),
              usage.output !== undefined &&
                tr("Out {value}", { value: usage.output }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
      )}
      {message && (
        <Actions
          {...shared}
          message={message}
          latest={latest}
          allowFork={last}
        />
      )}
    </div>
  );
  const waiting = busy && turn.status === "waiting_for_input";
  return (
    <MessageRow from="assistant" animateIn={animate} className="wrap-anywhere">
      <MessageContent>
        {firstReply && (
          <MessageHeader className="max-w-full">
            <span className="truncate font-medium text-foreground/80">
              {provider}
            </span>
            {turn.model && <span className="truncate">{turn.model}</span>}
            {turn.effort && (
              <span className="chat-extra truncate">{turn.effort}</span>
            )}
            {turn.createdAt && (
              <time
                className="chat-extra shrink-0"
                title={new Date(turn.createdAt).toLocaleString(locale)}
              >
                {new Date(turn.createdAt).toLocaleTimeString(locale, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            )}
          </MessageHeader>
        )}
        <div data-reply="" className="w-full min-w-0 text-(length:--text-ui)">
          {firstReply && <ActivityWidgets turn={turn} />}
          <StreamingResponse
            status={status}
            announce={false}
            copyText={text}
            labels={{ copy: tr("Copy message"), copied: tr("Copied") }}
            sources={sources}
            sourcesOpen={sourceState.open}
            onSourcesOpenChange={sourceState.onOpenChange}
            showActions={!!text}
            trailingActions={footer}
          >
            {firstReply ? (
              <ActivityLog turn={turn} text={body} visuals={visuals} />
            ) : (
              <ReplyMarkdown
                visuals={visuals}
                text={body}
                streaming={busy}
                disclosureId={message?.id}
              />
            )}
            {preview && (
              <div className="mt-3 min-w-0">
                <Slot
                  name="chat.widgets/v1"
                  context={{
                    preview: {
                      tag: preview.tag,
                      data: preview.data,
                      chatId: chat.id,
                      turnId: turn.id,
                      archived: chat.archived,
                    },
                  }}
                />
                <div className="hidden first:block">
                  <Markdown text={preview.line} streaming={false} />
                </div>
              </div>
            )}
            {firstReply && (
              <Files
                key={`${turn.id}:${turn.images?.length ?? 0}`}
                turn={turn}
                archived={chat.archived}
                output
              />
            )}
          </StreamingResponse>
          {last &&
            (busy && !waiting && error ? (
              <p role="status" className="text-muted-foreground">
                {tr("Disconnected")}
              </p>
            ) : (
              (turn.status !== "running" ||
                (!text &&
                  !turn.activities?.length &&
                  !turn.subagents?.length)) && <Status turn={turn} />
            ))}
          {(!text || busy) && tokens && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {tokens} {tr("tokens")}
            </span>
          )}
          {last &&
            !chat.archived &&
            ["failed", "interrupted", "cancelled"].includes(turn.status) &&
            messages[0]?.role === "user" && <Retry turn={turn} />}
        </div>
      </MessageContent>
    </MessageRow>
  );
}
