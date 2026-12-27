import { useTranslation } from "@inf.codes/i18n";
import {
  ComposerActions,
  type Dispatch,
  PluginSlot,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { ArrowUp, Monitor, Wifi, WifiOff } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type ChatRow,
  canSend,
  type Delivery,
  type Draft,
  joinPages,
  LastReply,
  type Page,
  readPage,
} from "./model";

export function EmptyChat() {
  return (
    <div className="flex min-h-0 flex-1 select-none items-center justify-center gap-2.5 text-muted-foreground">
      <span aria-hidden="true" className="inf-wordmark h-8" />
      <span className="sr-only">inf.codes</span>
    </div>
  );
}

export const History = memo(function History({
  chat,
  dispatch,
}: {
  chat: ChatRow;
  dispatch: Dispatch;
}) {
  const { t, i18n } = useTranslation("chats");
  const {
    nodeId,
    item: { id, messageCount },
    online,
  } = chat;
  const [page, setPage] = useState<Page>();
  const [status, setStatus] = useState<
    "loading" | "earlier" | "ready" | "error"
  >("loading");
  const request = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const anchor = useRef<number | null>(null);
  const load = useCallback(
    async (before?: number) => {
      const current = ++request.current;
      setStatus(before ? "earlier" : "loading");
      try {
        const result = await dispatch(nodeId, {
          plugin: "chats",
          action: "messages",
          payload: before ? { id, before } : { id },
        });
        if (current !== request.current) return;
        const incoming = readPage(result);
        const box = viewport.current;
        if (box) {
          const distance = box.scrollHeight - box.scrollTop;
          anchor.current = before
            ? distance
            : distance - box.clientHeight < 48
              ? 0
              : null;
        }
        setPage((previous) => {
          if (!previous) return incoming;
          return before
            ? joinPages(incoming, previous)
            : joinPages(previous, incoming);
        });
        setStatus("ready");
      } catch {
        if (current === request.current) setStatus("error");
      }
    },
    [nodeId, id, dispatch],
  );

  useEffect(() => {
    if (online && messageCount > 0) void load();
    return () => {
      request.current++;
    };
  }, [load, messageCount, online]);

  useLayoutEffect(() => {
    const box = viewport.current;
    if (page && box && anchor.current !== null) {
      box.scrollTop = box.scrollHeight - anchor.current;
    }
  }, [page]);

  useLayoutEffect(() => {
    const box = viewport.current;
    const list = content.current;
    if (!box || !list) return;
    const observer = new ResizeObserver(() => {
      if (following.current && box.clientHeight)
        box.scrollTop = box.scrollHeight;
    });
    observer.observe(list);
    observer.observe(box);
    return () => observer.disconnect();
  }, [messageCount > 0]);

  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  if (!messageCount) return <EmptyChat />;
  return (
    <div
      ref={viewport}
      onScroll={(event) => {
        const box = event.currentTarget;
        if (box.clientHeight)
          following.current =
            box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      }}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 [overflow-anchor:none] sm:px-6"
    >
      <div ref={content} className="mx-auto max-w-[46rem] space-y-4 py-6">
        {page?.hasMore && online && (
          <div className="text-center">
            <Button
              size="sm"
              variant="ghost"
              className="min-h-10 text-[13px] text-muted-foreground sm:min-h-8"
              disabled={status !== "ready"}
              onClick={() => void load(page.messages[0]?.id)}
            >
              {t(status === "earlier" ? "loading" : "earlier")}
            </Button>
          </div>
        )}
        {page ? (
          <ol
            aria-label={t("messages")}
            aria-live="polite"
            className="space-y-5"
          >
            {page.messages.map(({ id, text, createdAt, role }) => (
              <li
                key={id}
                className={`flex flex-col gap-1 ${role === "assistant" ? "items-start" : "items-end"}`}
              >
                <span className="sr-only">{t(role)}</span>
                <p
                  className={`text-[14px] leading-[21px] whitespace-pre-wrap [overflow-wrap:anywhere] ${role === "assistant" ? "w-full" : "max-w-[95%] rounded-xl border border-border/50 bg-accent/65 px-3.5 py-2.5 sm:max-w-[85%]"}`}
                  dir="auto"
                >
                  {text}
                </p>
                <time
                  dateTime={new Date(createdAt).toISOString()}
                  className="px-1 text-[11px] text-muted-foreground tabular-nums"
                >
                  {format.format(createdAt)}
                </time>
              </li>
            ))}
          </ol>
        ) : !online || status === "loading" ? (
          <p
            role="status"
            className="py-12 text-center text-[13px] text-muted-foreground"
          >
            {t(online ? "loading" : "offlineHistory")}
          </p>
        ) : null}
        {online && status === "error" && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-center gap-2 text-[13px]"
          >
            {t("readError")}
            <Button variant="outline" onClick={() => void load()}>
              {t("retry")}
            </Button>
          </div>
        )}
        <LastReply
          value={
            page?.messages
              .filter((message) => message.role === "assistant")
              .at(-1)?.turnId
          }
        >
          <PluginSlot name="timeline" />
        </LastReply>
      </div>
    </div>
  );
});

interface ComposerProps {
  mode?: Delivery["mode"];
  recording?: boolean;
  draft: Draft;
  update: (draft: Draft) => void;
  nodeId: string;
  nodes: string[];
  online: boolean;
  onTarget?: (nodeId: string) => void;
  onSend: () => void;
}

export function Composer({
  mode = "send",
  recording = false,
  draft,
  update,
  nodeId,
  nodes,
  online,
  onTarget,
  onSend,
}: ComposerProps) {
  const { t } = useTranslation("chats");
  const field = useRef<HTMLTextAreaElement>(null);
  const formId = useId();
  const { text, status } = draft;
  const sending = status === "sending";
  const length = Array.from(text).length;
  const unknown = status === "unknownSend" || status === "unknownCreate";
  const allowed = !recording && mode === "send" && canSend(draft, online);
  const Connection = online ? Wifi : WifiOff;

  function change(text: string) {
    update({ text, status: unknown ? status : "idle" });
  }

  return (
    <div className="shrink-0 px-3 pb-2 text-[13px] sm:px-6">
      <div className="mx-auto max-w-[46rem]">
        {(unknown || status === "failed") && (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center gap-2 text-[13px]"
          >
            {t(status)}
            {unknown && (
              <Button
                type="button"
                variant="outline"
                disabled={!online}
                onClick={() => update({ text, status: "idle" })}
              >
                {t("checked")}
              </Button>
            )}
          </div>
        )}
        <div className="rounded-xl border border-foreground/10 bg-foreground/2 p-2 transition-colors focus-within:border-foreground/25">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (allowed) onSend();
            }}
          >
            <Textarea
              ref={field}
              aria-label={t("message")}
              placeholder={t(onTarget ? "firstMessage" : "message")}
              className="max-h-[28dvh] min-h-16 resize-none rounded-none border-none bg-transparent px-1.5 pt-1.5 text-[13px] leading-5 shadow-none focus-visible:ring-0 md:text-[13px] dark:bg-transparent"
              value={text}
              readOnly={sending}
              aria-invalid={length > 4096}
              onChange={(event) => change(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  allowed &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  (event.ctrlKey ||
                    event.metaKey ||
                    !window.matchMedia("(pointer: coarse)").matches)
                ) {
                  event.preventDefault();
                  if (!event.repeat) event.currentTarget.form?.requestSubmit();
                }
              }}
            />
          </form>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {!sending && (
              <ComposerActions
                onInsert={(prompt) => {
                  change(text ? `${text}\n${prompt}` : prompt);
                  requestAnimationFrame(() => field.current?.focus());
                }}
              />
            )}
            {onTarget && (
              <div className="relative min-w-0 max-w-[34%] text-muted-foreground">
                <Monitor
                  aria-hidden="true"
                  strokeWidth={1.6}
                  className="pointer-events-none absolute top-1/2 left-1.5 size-3.5 -translate-y-1/2"
                />
                <NativeSelect
                  className="max-w-full [&>select]:cursor-pointer [&>select]:truncate [&>select]:border-transparent [&>select]:bg-transparent dark:[&>select]:bg-transparent [&>select]:pr-6 [&>select]:pl-7 [&>select]:text-[13px] [&>select]:hover:bg-accent/50 [&>svg]:right-1.5 [&>svg]:size-3.5"
                  aria-label={t("computer")}
                  disabled={recording || sending || !nodes.length || unknown}
                  value={nodeId}
                  onChange={(event) => onTarget(event.target.value)}
                >
                  {!nodes.includes(nodeId) && (
                    <NativeSelectOption value={nodeId} disabled>
                      {nodeId || t("computer")}
                    </NativeSelectOption>
                  )}
                  {nodes.map((id) => (
                    <NativeSelectOption key={id} value={id}>
                      {id}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
            <PluginSlot name="composer" />
            <div className="ml-auto flex max-w-full items-center gap-1">
              <PluginSlot name="voice" />
              {mode === "busy" ? (
                <PluginSlot name="submit" />
              ) : (
                <Button
                  type="submit"
                  form={formId}
                  aria-label={t(sending ? "sending" : "send")}
                  title={t(sending ? "sending" : "send")}
                  size="icon"
                  className="size-9 rounded-md disabled:bg-accent disabled:text-muted-foreground disabled:opacity-100 sm:size-8"
                  disabled={!allowed}
                >
                  <ArrowUp
                    className="size-[18px]"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </Button>
              )}
            </div>
          </div>
        </div>
        <div className="flex min-h-8 items-center gap-1.5 px-1.5 pt-1 text-xs text-muted-foreground">
          <Connection
            className="size-3.5 shrink-0"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <span role="status" className="truncate">
            {nodeId
              ? t(online ? "connected" : "disconnected", { node: nodeId })
              : t("noComputer")}
          </span>
          {length > 0 && (
            <span
              className={`ml-auto shrink-0 tabular-nums ${length > 4096 ? "text-destructive" : ""}`}
            >
              {length} / 4096
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
