import arrowUp from "@iconify-icons/ph/arrow-up-bold";
import cpu from "@iconify-icons/ph/cpu";
import stop from "@iconify-icons/ph/square-fill";
import {
  defineView,
  errorMessage,
  Icon,
  type Selection,
  Slot,
  useCore,
} from "@inf.codes/ui-runtime";
import { useRef, useState } from "react";

type Draft = {
  text: string;
  operationId?: string;
  busy?: boolean;
  error?: string;
};

function Composer({ chat }: Selection) {
  const { state, call, plugin } = useCore();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const input = useRef<HTMLTextAreaElement>(null);
  if (!chat) return null;
  const chatId = chat.id;
  const turn = state?.turns.find(
    (t) =>
      t.chatId === chatId &&
      (t.status === "running" || t.status === "waiting_for_input"),
  );
  const waiting = turn?.status === "waiting_for_input";
  const key = waiting ? (turn.interactionId ?? turn.id) : chatId;
  const draft = drafts[key] ?? { text: "" };
  const enabled = !!draft.text.trim() && !draft.busy && (!turn || waiting);

  function update(next: Draft) {
    setDrafts((all) => ({ ...all, [key]: next }));
  }

  async function send() {
    if (!enabled) return;
    const text = draft.text.trim();
    const operationId =
      draft.operationId ??
      crypto.randomUUID?.() ??
      crypto.getRandomValues(new Uint32Array(4)).join("-");
    update({ ...draft, operationId, busy: true, error: undefined });
    try {
      if (waiting) {
        await call("turns.respond", {
          turnId: turn.id,
          interactionId: turn.interactionId,
          answer: text,
        });
      } else {
        await plugin("inf.conversation", "send", {
          chatId,
          providerId: "inf.provider-test",
          text,
          operationId,
        });
      }
      update({ text: "" });
    } catch (reason) {
      // Retrying an unchanged draft must reuse the original operation ID.
      update({ text: draft.text, operationId, error: errorMessage(reason) });
    }
  }

  async function cancel() {
    if (!turn) return;
    update({ ...draft, busy: true });
    try {
      await call("turns.cancel", { turnId: turn.id });
      update({ ...draft, error: undefined });
    } catch (reason) {
      update({ ...draft, error: errorMessage(reason) });
    }
  }

  return (
    <div className="cp-footer">
      <form
        className="cp-composer"
        onSubmit={(event) => {
          event.preventDefault();
          input.current?.focus();
          void send();
        }}
      >
        {draft.error && <p role="alert">{draft.error}</p>}
        <textarea
          key={key}
          ref={input}
          rows={2}
          aria-label={waiting ? "Reply" : "Message"}
          placeholder={
            waiting ? "Type your reply…" : "Message the local test provider…"
          }
          value={draft.text}
          readOnly={draft.busy}
          onChange={(event) => update({ text: event.target.value })}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="cp-toolbar">
          <span title="inf.provider-test">
            <Icon glyph={cpu} size={15} />
            Local echo
          </span>
          <Slot name="composer.actions/v1" context={{ chat, turn }} />
          {turn && (
            <button
              className="cp-stop"
              type="button"
              disabled={draft.busy}
              onClick={cancel}
            >
              <Icon glyph={stop} size={12} />
              Stop
            </button>
          )}
          {(!turn || waiting) && (
            <button
              className="wb-primary"
              type="submit"
              disabled={!enabled}
              aria-label={waiting ? "Send reply" : "Send message"}
              title="Send (Enter)"
            >
              <Icon glyph={arrowUp} size={17} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

export default defineView((ui) => ui.slots.add("chat.composer/v1", Composer));
