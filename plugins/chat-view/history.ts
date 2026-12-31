import {
  type Chat,
  errorMessage,
  type Message,
  type Turn,
  useCore,
} from "@inf.codes/ui-runtime";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type Page = { turns: Turn[]; messages: Message[]; hasMore?: boolean };
export type Delivery = {
  chatId: string;
  title?: string;
  taskId: string;
  label: string;
};
export type Row = {
  turn: Turn;
  messages: Message[];
  provider: string;
  delivery?: Delivery;
};
export type History = { rows: Row[]; hasMore: boolean };
export type Read = (beforeTurnId?: string, limit?: number) => Promise<History>;
export const pageSize = 20;

// Only the plugin that submitted this turn owns the envelope. Pasting one in
// a prompt, replying to a question, or quoting it in an answer is ordinary text.
export function controlInput(turn: Turn, messages: Message[], chats: Chat[]) {
  const first = messages[0];
  if (
    turn.origin ||
    turn.initiator?.split("/").at(-1) !== "inf.inf-control" ||
    first?.role !== "user"
  )
    return { messages };
  const header =
    /^\[Inf Control · (assignment|message) · task ([a-f0-9]{32}) · from chat\/[a-f0-9]{24}\/([a-f0-9-]{36})\]\r?\n/.exec(
      first.text,
    );
  if (!header) return { messages };
  const [prefix, kind, taskId, chatId] = header;
  const title = chats.find((c) => c.id === chatId)?.title;
  const label = kind === "assignment" ? "Task from" : "Message from";
  return {
    delivery: { chatId, title, taskId, label },
    messages: [
      { ...first, text: first.text.slice(prefix.length) },
      ...messages.slice(1),
    ],
  };
}

function mergeSnapshot(loaded: History, latest: History): History {
  if (!latest.hasMore) return latest;
  if (!latest.rows.length) return loaded.rows.length ? loaded : latest;
  const start = loaded.rows.findIndex(
    (row) => row.turn.id === latest.rows[0].turn.id,
  );
  // A snapshot can skip an arbitrary range while offline. Never silently join
  // disjoint windows; fetch the intervening range via the owner on demand.
  if (start < 0) return latest;
  return {
    rows: [...loaded.rows.slice(0, start), ...latest.rows],
    hasMore: loaded.hasMore,
  };
}

export function useHistory(chat: Chat) {
  const { state, query } = useCore();
  const mapRows = useCallback(
    (data: Page): History => {
      const groups = new Map<string, Message[]>();
      for (const message of data.messages) {
        if (message.chatId !== chat.id) continue;
        const group = groups.get(message.turnId) ?? [];
        group.push(message);
        groups.set(message.turnId, group);
      }
      const rows = data.turns
        .filter((t) => t.chatId === chat.id)
        .map((turn) => ({
          turn,
          ...controlInput(turn, groups.get(turn.id) ?? [], state?.chats ?? []),
          provider:
            state?.plugins.find((item) => item.provider?.id === turn.providerId)
              ?.provider?.name ??
            (turn.providerId || "Assistant"),
        }));
      return { rows, hasMore: !!data.hasMore };
    },
    [chat.id, state?.plugins, state?.chats],
  );

  const snapshot = useMemo(
    () =>
      mapRows({
        turns: state?.turns ?? [],
        messages: state?.messages ?? [],
        hasMore: chat.hasMore,
      }),
    [state, chat.hasMore, mapRows],
  );
  const [history, setHistory] = useState(snapshot);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const cursor = useRef(history.rows[0]?.turn.id);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    setHistory((current) => mergeSnapshot(current, snapshot));
  }, [snapshot]);
  useLayoutEffect(() => {
    cursor.current = history.rows[0]?.turn.id;
  }, [history]);

  const read = useCallback<Read>(
    async (beforeTurnId, limit = pageSize) => {
      const data = await query<Page>("plugin.call", {
        plugin: "inf.conversation",
        method: "page",
        params: { chatId: chat.id, beforeTurnId, limit },
      });
      const parsed = mapRows(data);
      if (
        (!parsed.rows.length && parsed.hasMore) ||
        parsed.rows.some((row) => row.turn.id === beforeTurnId)
      )
        throw Error("Chat history did not advance.");
      return parsed;
    },
    [query, chat.id, mapRows],
  );

  const previous = useCallback(
    async (prepare?: () => void) => {
      if (busy) return;
      const before = cursor.current;
      setBusy(true);
      try {
        const older = await read(before);
        if (!active.current || cursor.current !== before) return;
        if (older.rows.length) prepare?.();
        setProblem("");
        setHistory((current) => {
          if (current.rows[0]?.turn.id !== before) return current;
          const seen = new Set(current.rows.map((row) => row.turn.id));
          return {
            rows: [
              ...older.rows.filter((row) => !seen.has(row.turn.id)),
              ...current.rows,
            ],
            hasMore: older.hasMore,
          };
        });
      } catch (error) {
        if (active.current) setProblem(errorMessage(error));
      } finally {
        if (active.current) setBusy(false);
      }
    },
    [read, busy],
  );

  useEffect(() => {
    if (!history.rows.length && history.hasMore && !busy && !problem)
      void previous();
  }, [history, previous, busy, problem]);
  return { history, previous, busy, problem, read };
}

// Export takes a snapshot of the visible window and fetches each older page
// only after the user opens Export. Stop paging as soon as the dialog closes.
export async function transcript(
  chat: Chat,
  latest: History,
  read: Read,
  cancelled: () => boolean,
) {
  const pages = [latest.rows];
  const seen = new Set(latest.rows.map((row) => row.turn.id));
  let chunk = latest;
  while (chunk.hasMore) {
    if (cancelled()) return "";
    chunk = await read(chunk.rows[0]?.turn.id, 100);
    if (!chunk.rows.length) break;
    if (seen.has(chunk.rows[0].turn.id))
      throw Error("Chat history did not advance.");
    pages.push(chunk.rows.filter((row) => !seen.has(row.turn.id)));
    for (const row of chunk.rows) seen.add(row.turn.id);
  }
  return (
    [
      "# " + chat.title,
      ...pages
        .reverse()
        .flat()
        .flatMap(({ messages, turn, provider, delivery }) => [
          ...messages.map(
            (m, i) =>
              "## " +
              (delivery && i === 0
                ? delivery.label + " " + (delivery.title ?? "another chat")
                : turn.origin
                  ? "From chat " + turn.origin.title
                  : m.role === "user"
                    ? "You"
                    : provider) +
              "\n\n" +
              m.text,
          ),
          ...(turn.attachments ?? []).map((f) => "Attachment: " + f.name),
          ...(turn.images ?? []).map((f) => "Image: " + f.name),
          ...(turn.status === "completed"
            ? []
            : [
                "Status: " +
                  turn.status +
                  "\n" +
                  (turn.error ?? turn.question ?? ""),
              ]),
        ]),
    ].join("\n\n") + "\n"
  );
}
