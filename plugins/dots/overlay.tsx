import {
  ArrowUp,
  CircleCheck,
  LoaderCircle,
  RefreshCw,
  X,
} from "@inf.codes/ui/components/icons";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { type Selection, useCore, useI18n } from "@inf.codes/ui-runtime";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Avatar } from "./avatar";
import { useGrant } from "./control/access";
import { activity, displayPrompt, type Ticket } from "./control/commands";
import { useOrchestrator } from "./control/orchestrator";
import { actionName } from "./control/review";
import type { Link } from "./mcp/link";
import { usePhone } from "./phone";
import { edges, usePosition } from "./position";
import type { Status } from "./protocol";
import { useRoom } from "./room";

type Profile = Status["dots"][number];
const plugin = "inf.dots";
// No external embeds or app navigation from a message. URLs are selectable.
const Reply = memo(function Reply({ text }: { text: string }) {
  return (
    <div className="dots-reply">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <>{alt}</>,
          a: ({ children, href }) => (
            <>
              {children}
              {href &&
                /^https?:\/\//i.test(href) &&
                String(children) !== href && (
                  <span className="select-all"> ({href})</span>
                )}
            </>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
type Props = { bus: Link; selection: Selection };
export function Overlay({ bus, selection }: Props) {
  const { state, error, selected } = useCore();
  const info = state?.plugins.find((item) => item.id === plugin);
  if (!state || error || !info || info.enabled === false || info.provider)
    return null;
  return (
    <Connected
      key={JSON.stringify([state.identity.nodeId, selected])}
      bus={bus}
      selection={selection}
    />
  );
}

function Connected({ bus, selection }: Props) {
  const { query, state, changedPlugins } = useCore();
  const [data, receive] = useState<Status>();
  const read = useCallback(
    () =>
      query<Status>("plugin.call", { plugin, method: "status", params: {} }),
    [query],
  );
  const refresh = useSettingsRefresh({
    enabled: true,
    cursor: changedPlugins?.includes(plugin) ? state?.cursor : undefined,
    interval: 30000,
    read,
    onData: receive,
    onError: () => receive(undefined),
  });
  useEffect(() => {
    bus.addEventListener("change", refresh);
    return () => bus.removeEventListener("change", refresh);
  }, [bus, refresh]);
  const dot = data?.dots.find((d) => !d.paused && d.id === data.selected);
  return data && dot ? (
    <Chat
      key={JSON.stringify([data.connection, dot.id])}
      data={data}
      dot={dot}
      bus={bus}
      refresh={refresh}
      selection={selection}
    />
  ) : null;
}

function Chat({
  data,
  dot,
  bus,
  refresh,
  selection,
}: Props & { data: Status; dot: Profile; refresh: () => void }) {
  const { t: tr, locale } = useI18n("ui");
  const [open, expand] = useState(false);
  const title = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const launcher = useRef<HTMLButtonElement>(null);
  const [ticket, issued] = useState<Ticket>();
  const grant = useGrant(data, bus);
  const { plugin: invoke, selected } = useCore();
  const link = useSyncExternalStore(bus.listen, bus.read);
  const local = data.connector && selected === null;
  const native = !!grant && bus.native(data.mcp);
  const room = useRoom(
    data,
    open || !!ticket,
    refresh,
    issued,
    !!grant && !native,
    !!ticket,
  );
  const control = useOrchestrator(data, selection, grant, room, ticket, issued);
  const session = useRef({ control, invoke, data });
  useLayoutEffect(() => {
    session.current = { control, invoke, data };
  });
  useLayoutEffect(() => {
    if (native) session.current.control.stop();
  }, [native]);
  useLayoutEffect(() => {
    if (!local || !grant || grant.aborted) return;
    const { selected: dot, control: access, mcp } = session.current.data;
    const dispose = bus.bind(
      (signal, revision) => {
        const { worker } = session.current.control;
        if (!worker || grant.aborted || signal.aborted) throw Error();
        return worker.run(AbortSignal.any([signal, grant]), revision);
      },
      (frame) =>
        session.current.invoke(plugin, "connector", {
          dot,
          control: access,
          ...frame,
        }),
      mcp,
    );
    grant.addEventListener("abort", dispose, { once: true });
    return () => {
      grant.removeEventListener("abort", dispose);
      dispose();
    };
  }, [bus, grant, local]);
  const phone = usePhone(
    (signal) =>
      room.request("voice", { ...signal, connection: data.connection }),
    room.read,
    expand,
    native ? undefined : control.voice,
    native ? bus : undefined,
    link.step === "linked",
  );
  const { box, style, grab, moved, keyboard, reset } = usePosition(
    open,
    selection.chat?.archived
      ? undefined
      : (selection.chat?.id ?? selection.draft?.id),
  );
  const chatLabel = tr("Chat with {name}", { name: dot.name });
  const close = () => {
    expand(false);
    requestAnimationFrame(() =>
      launcher.current?.focus({ preventScroll: true }),
    );
  };
  useEffect(() => {
    const show = () => expand(true);
    bus.addEventListener("open", show);
    return () => bus.removeEventListener("open", show);
  }, [bus]);
  useLayoutEffect(() => {
    if (!open) return;
    follow.current = true;
    if (window.matchMedia("(pointer:fine)").matches)
      field.current?.focus({ preventScroll: true });
  }, [open]);
  const last = room.entries?.at(-1)?.id;
  useLayoutEffect(() => {
    const list = log.current;
    if (list && follow.current) list.scrollTop = list.scrollHeight;
  }, [open, last, room.pending, style?.width, style?.height, control.log]);
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [open, room.draft, style?.width]);
  const label = tr("Message {name}", { name: dot.name });
  const format = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const pending = room.pending;
  const notice = phone.notice;
  const result = notice && (
    <button
      className="dots-call-result"
      type="button"
      onClick={() => {
        if (notice.chatId) selection.openChat(notice.chatId);
        else expand(true);
      }}
    >
      <span className="truncate" role="status">
        {notice.state === "working"
          ? tr("Running in Inf…")
          : notice.state === "error"
            ? tr("Check the result in Inf")
            : notice.state === "duplicate"
              ? tr("Already received")
              : notice.state === "reply"
                ? tr("Reply in chat")
                : notice.action === "create"
                  ? tr("Chat created")
                  : notice.action === "send" || notice.action === "start"
                    ? tr("Message sent")
                    : tr("Done")}
        {notice.title && ` · ${notice.title}`}
      </span>
      <span className="dots-subtitle">
        {native ? "Inf MCP" : tr("Text result only")}
      </span>
    </button>
  );
  return (
    <div ref={box} className="dots-dock" style={style}>
      {!open && result}
      {!open ? (
        <div
          className={phone.active ? "dots-active" : "dots-launch"}
          data-dialing={phone.dialing}
        >
          <button
            ref={launcher}
            type="button"
            className="dots-avatar"
            aria-label={chatLabel}
            aria-haspopup="dialog"
            title={chatLabel}
            onPointerDown={grab}
            onClick={(event) => {
              if (!event.detail || !moved()) expand(true);
            }}
          >
            <Avatar look={dot.appearance} size={phone.active ? 40 : 48} />
            {phone.active && (
              <span className="dots-call-info">
                <bdi className="truncate text-sm font-medium">{dot.name}</bdi>
                <span className="dots-timer" role="status">
                  {phone.status}
                </span>
              </span>
            )}
          </button>
          {phone.active && phone.controls}
        </div>
      ) : (
        <>
          <section
            role="dialog"
            aria-labelledby={title}
            className="dots-panel"
            onKeyDown={(e) => {
              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.stopPropagation();
                close();
              }
            }}
          >
            <header
              className="dots-head"
              onPointerDown={(event) => {
                if (
                  event.target instanceof Element &&
                  !event.target.closest("button")
                )
                  grab(event);
              }}
            >
              <div className="dots-title">
                <Avatar look={dot.appearance} />
                <div className="min-w-0">
                  <h2 id={title} className="truncate text-sm font-semibold">
                    <bdi>{dot.name}</bdi>
                  </h2>
                  <p className="dots-subtitle" role="status">
                    {phone.active
                      ? phone.status
                      : control.action
                        ? actionName(tr, control.action)
                        : grant
                          ? tr("Orchestrator")
                          : tr("Personal Dot")}
                  </p>
                </div>
              </div>
              {ticket && (
                <button
                  type="button"
                  className="dots-tool"
                  title={tr("Stop orchestration")}
                  aria-label={tr("Stop orchestration")}
                  onClick={control.stop}
                >
                  <span className="size-3 rounded-sm bg-current" />
                </button>
              )}
              {data.voice && phone.controls}
              <button
                type="button"
                className="dots-tool"
                aria-label={tr("Minimize chat")}
                title={tr("Minimize chat")}
                onClick={close}
              >
                <X size={18} />
              </button>
            </header>
            <div
              className="dots-log"
              ref={log}
              role="log"
              aria-label={tr("Recent messages")}
              onScroll={(e) => {
                const node = e.currentTarget;
                follow.current =
                  node.scrollHeight - node.clientHeight - node.scrollTop < 52;
              }}
            >
              {!room.entries && !room.offline && (
                <p className="dots-placeholder" role="status">
                  <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" />
                  {tr("Loading…")}
                </p>
              )}
              {room.entries?.length === 0 && !pending && (
                <div className="dots-placeholder">
                  <Avatar look={dot.appearance} size={76} />
                  <p>
                    {tr("Start a conversation with {name}.", {
                      name: dot.name,
                    })}
                  </p>
                </div>
              )}
              {room.entries?.map((message) => {
                const item = activity(message);
                if (item?.report) return null;
                if (item) {
                  const results = control.log.get(message.id);
                  return (
                    <div key={message.id} className="dots-event">
                      {!item.actions.length && tr("Inf action requested")}
                      {item.actions.map((command, i) => {
                        const result = results?.[i];
                        const chatId = result?.chatId;
                        const title = result?.title ?? command.title;
                        return (
                          <div key={i}>
                            {result && !result.error && (
                              <CircleCheck
                                size={14}
                                className="inline-block align-text-bottom mr-1"
                              />
                            )}
                            {actionName(tr, command.action)}
                            {title && " · "}
                            {chatId && title ? (
                              <button
                                type="button"
                                className="dots-link"
                                onClick={() => selection.openChat(chatId)}
                              >
                                {title}
                              </button>
                            ) : (
                              title
                            )}
                            {result?.error && (
                              <div className="text-destructive">
                                {tr(
                                  "Action unavailable. Check Inf before retrying.",
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                }
                return (
                  <div
                    className="dots-line"
                    key={message.id}
                    data-mine={message.mine}
                  >
                    <div className="dots-bubble" dir="auto">
                      {message.mine ? (
                        displayPrompt(message.text)
                      ) : (
                        <Reply text={message.text} />
                      )}
                    </div>
                    <time
                      className="dots-time"
                      dateTime={new Date(message.at).toISOString()}
                      title={new Date(message.at).toLocaleString(locale)}
                    >
                      {format.format(message.at)}
                    </time>
                  </div>
                );
              })}
              {pending &&
                !room.entries?.some((item) => item.id === pending.id) && (
                  <div className="dots-line" data-mine="true">
                    <p className="dots-bubble" dir="auto">
                      {pending.text}
                    </p>
                    <span className="dots-time" role="status">
                      {pending.id ? tr("Sent") : tr("Sending…")}
                    </span>
                  </div>
                )}
            </div>
            {control.problem && (
              <div className="dots-notice" role="alert">
                <p>{tr("Orchestration stopped. Check Inf before retrying.")}</p>
                <button
                  className="dots-tool"
                  type="button"
                  aria-label={tr("Dismiss")}
                  onClick={control.clear}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            {room.draft.length > room.maxLength && (
              <p className="dots-context" role="alert">
                {tr("Shorten this message to use Inf Control.")}
              </p>
            )}
            {(phone.problem || room.uncertain || room.offline) && (
              <div className="dots-notice" role="alert">
                <p>
                  {phone.problem ||
                    (room.uncertain
                      ? tr(
                          "Delivery is uncertain. Check the chat before sending again.",
                        )
                      : tr("Could not load messages."))}
                </p>
                {room.offline && (
                  <button
                    type="button"
                    className="dots-tool"
                    aria-label={tr("Try again")}
                    disabled={room.loading}
                    onClick={room.read}
                  >
                    <RefreshCw size={17} />
                  </button>
                )}
                {(phone.problem || room.uncertain) && (
                  <button
                    type="button"
                    className="dots-tool"
                    aria-label={tr("Dismiss")}
                    onClick={phone.problem ? phone.clear : room.dismiss}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            )}
            <form
              className="dots-composer"
              onSubmit={(event) => {
                event.preventDefault();
                if (!room.canSend || control.action || control.speaking) return;
                follow.current = true;
                void control.send(bus.native(data.mcp));
                field.current?.focus({ preventScroll: true });
              }}
            >
              <textarea
                rows={1}
                ref={field}
                autoCapitalize="sentences"
                maxLength={room.maxLength}
                dir="auto"
                aria-label={label}
                placeholder={label}
                value={room.draft}
                onChange={(event) => room.write(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    if (!event.repeat)
                      event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <button
                className="dots-tool dots-send"
                type="submit"
                disabled={!room.canSend || !!control.action || control.speaking}
                aria-label={tr("Send to Dot")}
                title={tr("Send to Dot")}
              >
                <ArrowUp size={19} />
              </button>
            </form>
          </section>
          {edges.map((edge) =>
            edge === "nw" ? (
              <button
                key={edge}
                type="button"
                className="dots-resize"
                data-edge={edge}
                aria-label={tr("Resize chat")}
                title={tr(
                  "Drag or use arrow keys to resize. Double-click to reset.",
                )}
                onPointerDown={(event) => grab(event, edge)}
                onKeyDown={keyboard}
                onClick={(event) => {
                  if (event.detail === 0 || event.detail === 2) reset();
                }}
              >
                <svg
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                  width="16"
                  height="16"
                >
                  <path
                    d="M3 9 9 3M5 12 12 5"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeWidth="1.5"
                  />
                </svg>
              </button>
            ) : (
              <span
                key={edge}
                className="dots-resize"
                aria-hidden="true"
                data-edge={edge}
                onPointerDown={(event) => grab(event, edge)}
                onDoubleClick={reset}
              />
            ),
          )}
        </>
      )}
    </div>
  );
}
