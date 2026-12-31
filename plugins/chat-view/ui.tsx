import pencil from "@iconify-icons/ph/pencil-simple";
import {
  type Chat,
  defineView,
  errorMessage,
  Icon,
  type Selection,
  Slot,
  type Turn,
  useCore,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";

function Rename({ chat }: { chat: Chat }) {
  const { plugin } = useCore();
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(chat.title);
  const [revision, setRevision] = useState(chat.revision);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <>
      <button
        type="button"
        className="wb-icon"
        title="Rename chat"
        aria-label="Rename chat"
        onClick={() => {
          setTitle(chat.title);
          setRevision(chat.revision);
          setError("");
          dialog.current?.showModal();
        }}
      >
        <Icon glyph={pencil} size={15} />
      </button>
      <dialog className="cv-rename" ref={dialog} aria-label="Rename chat">
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            try {
              await plugin("inf.conversation", "rename", {
                chatId: chat.id,
                title: title.trim(),
                expectedRevision: revision,
              });
              dialog.current?.close();
            } catch (reason) {
              setError(errorMessage(reason));
            } finally {
              setPending(false);
            }
          }}
        >
          <label htmlFor="chat-title">Rename chat</label>
          <input
            id="chat-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          {error && <p role="alert">{error}</p>}
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            className="wb-primary"
            type="submit"
            disabled={!title.trim() || pending}
          >
            Save
          </button>
        </form>
      </dialog>
    </>
  );
}

function Status({ turn }: { turn: Turn }) {
  switch (turn.status) {
    case "failed":
      return <p role="alert">{turn.error || "Provider failed"}</p>;
    case "cancelled":
      return <p className="cv-note">Stopped</p>;
    case "interrupted":
      return <p className="cv-note">Interrupted. No messages were resent.</p>;
    case "running":
      return (
        <p className="cv-note" role="status">
          Running…
        </p>
      );
    case "waiting_for_input":
      return (
        <p className="cv-question">
          {turn.question || "Waiting for your reply"}
        </p>
      );
    case "completed":
      return null;
  }
}

function Timeline({ chat }: { chat: Chat }) {
  const { state } = useCore();
  const timeline = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const messages =
    state?.messages.filter((message) => message.chatId === chat.id) ?? [];
  const turns = state?.turns.filter((turn) => turn.chatId === chat.id) ?? [];

  useLayoutEffect(() => {
    const node = timeline.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  });

  // Keep the terminal outcome visible with its turn, including failed
  // requests with no assistant message.
  const groups = new Map<string, typeof messages>();
  for (const message of messages) {
    const group = groups.get(message.turnId) ?? [];
    group.push(message);
    groups.set(message.turnId, group);
  }
  return (
    <div
      className="cv-history"
      ref={timeline}
      role="log"
      aria-label="Messages"
      onScroll={(e) => {
        const node = e.currentTarget;
        follow.current =
          node.scrollHeight - node.clientHeight - node.scrollTop < 48;
      }}
    >
      <div className="cv-column">
        {!turns.length && (
          <div className="cv-empty">
            <span className="wb-logo" />
            <h1>Start a conversation</h1>
            <p>The local test provider echoes your messages.</p>
            <p>
              Try <code>/ask Continue?</code> for a question or{" "}
              <code>/wait</code> to test stopping a turn.
            </p>
          </div>
        )}
        {turns.map((turn) => (
          <section key={turn.id}>
            {groups.get(turn.id)?.map((message) => (
              <article key={message.id} className={`cv-${message.role}`}>
                <strong>
                  {message.role === "user" ? "You" : turn.providerId}
                </strong>
                <p>{message.text}</p>
                <Slot
                  name="chat.message.actions/v1"
                  context={{ message, turn }}
                />
              </article>
            ))}
            <Status turn={turn} />
          </section>
        ))}
      </div>
    </div>
  );
}

function Conversation(context: Selection) {
  if (!context.chat) return null;
  return (
    <>
      <Timeline key={context.chat.id} chat={context.chat} />
      <Slot name="chat.composer/v1" context={context} />
    </>
  );
}

export default defineView((ui) => {
  ui.slots.add("workbench.main/v1", Conversation);
  ui.slots.add(
    "workbench.header.actions/v1",
    ({ chat }: Selection) => chat && <Rename key={chat.id} chat={chat} />,
  );
});
