import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import {
  FileText,
  ImageIcon,
  LoaderCircle,
  RotateCw,
  WifiOff,
} from "@inf.codes/ui/components/icons";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  type Attachment,
  downloadAttachment,
  imageUrl,
} from "../chats/attachments";
import type { ChatRow, Message } from "../chats/model";
import { AttachmentPreview } from "./image-preview";
import { MessageText } from "./response";

// Keep capacity free on the relay for a live turn and stops/approvals.
// A queued preview checks its abort signal before requesting its first byte.
const downloads = new WeakMap<Dispatch, Promise<void>>();
export function queuedDownload(dispatch: Dispatch, load: () => Promise<void>) {
  const next = (downloads.get(dispatch) ?? Promise.resolve()).then(load);
  downloads.set(
    dispatch,
    next.catch(() => {}),
  );
  return next;
}

type Preview = { src?: string; text?: Uint8Array };
type Source = { chat: ChatRow; dispatch: Dispatch; entry: Message };

// The parent keys each preview by node, chat, message/turn and file. The
// transfer lives only for that mount, including across live snapshot updates.
export function useVisibleDownload<E extends HTMLElement, T>(
  dispatch: Dispatch | undefined,
  enabled: boolean,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const ref = useRef<E>(null);
  const [content, setContent] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const download = useEffectEvent(read);
  useEffect(() => {
    if (!dispatch || !enabled || content !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = () => {
      if (signal.aborted) return;
      setFailed(false);
      void queuedDownload(dispatch, async () => {
        signal.throwIfAborted();
        const result = await download(signal);
        if (!signal.aborted) setContent(result);
      }).catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    };
    const observer =
      typeof IntersectionObserver !== "undefined" && ref.current
        ? new IntersectionObserver(
            (entries, instance) => {
              if (entries.some((entry) => entry.isIntersecting)) {
                instance.disconnect();
                load();
              }
            },
            { rootMargin: "180px" },
          )
        : undefined;
    if (observer && ref.current) observer.observe(ref.current);
    else queueMicrotask(load);
    return () => {
      controller.abort();
      observer?.disconnect();
    };
  }, [dispatch, enabled, content, attempt]);
  return { ref, content, failed, retry: () => setAttempt((n) => n + 1) };
}

function HistoryFile({
  file,
  number,
  chat,
  entry,
  dispatch,
}: Source & { file: Attachment; number: number }) {
  const { t } = useTranslation("chat-renderer");
  const {
    online,
    nodeId,
    item: { id },
  } = chat;
  const { id: messageId } = entry;
  const { name, mimeType } = file;
  const { ref, content, failed, retry } = useVisibleDownload<
    HTMLLIElement,
    Preview
  >(dispatch, online, async (signal) => {
    const result = await downloadAttachment(
      dispatch,
      nodeId,
      id,
      messageId,
      file,
      signal,
    );
    return mimeType === "text/plain"
      ? { text: result.bytes }
      : { src: imageUrl(result) };
  });
  const image = mimeType !== "text/plain";
  const style =
    "relative grid place-items-center overflow-hidden rounded-xl border border-foreground/10 bg-foreground/5 outline-none hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring " +
    (image ? "h-24 w-32 max-w-full sm:h-32 sm:w-44" : "h-12 max-w-52 px-3");
  return (
    <li ref={ref} className="min-w-0 max-w-full">
      {content ? (
        <AttachmentPreview
          className={style}
          name={name}
          closeLabel={t("closePreview")}
          image={content.src}
          text={content.text}
        >
          {content.src ? (
            <>
              <img
                draggable={false}
                src={content.src}
                className="absolute inset-0 size-full object-cover object-top outline -outline-offset-1 outline-black/10 dark:outline-white/10"
                alt=""
              />
              <span className="absolute bottom-1 left-1 rounded-full bg-black/70 px-1.5 py-px text-xs text-white">
                #{number}
              </span>
            </>
          ) : (
            <span className="flex min-w-0 max-w-full items-center gap-1.5 text-xs">
              <FileText aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate">{name}</span>
            </span>
          )}
        </AttachmentPreview>
      ) : (
        <button
          type="button"
          className={style}
          disabled={!failed || !online}
          title={name}
          aria-label={[
            !online ? t("notConnected") : failed ? t("retry") : t("loading"),
            name,
          ].join(" ")}
          onClick={retry}
        >
          {!online ? (
            <WifiOff aria-hidden="true" className="size-4" />
          ) : failed ? (
            <RotateCw aria-hidden="true" className="size-4" />
          ) : (
            <LoaderCircle
              aria-hidden="true"
              className="size-4 motion-safe:animate-spin"
            />
          )}
          <span className="max-w-28 truncate text-xs text-muted-foreground">
            {name}
          </span>
        </button>
      )}
    </li>
  );
}

export function HistoryFiles(source: Source) {
  const { t } = useTranslation("chat-renderer");
  const { entry, chat } = source;
  return (
    <ul
      aria-label={t("attachments")}
      className="flex max-w-full flex-wrap justify-end gap-1.5"
    >
      {entry.attachments?.map((file, index) => (
        <HistoryFile
          key={JSON.stringify([chat.key, entry.id, file.id])}
          file={file}
          number={index + 1}
          {...source}
        />
      ))}
    </ul>
  );
}

export function AnnotatedText({ entry }: { entry: Message }) {
  const { t } = useTranslation("chat-renderer");
  if (!entry.attachments?.length)
    return <MessageText text={entry.text} plain />;
  const parts: ReactNode[] = [];
  let previous = 0;
  for (const match of entry.text.matchAll(/\[(Image|File) #([1-9]\d?)\]/g)) {
    const index = Number(match[2]);
    const file = entry.attachments[index - 1];
    if (!file || (file.mimeType === "text/plain") !== (match[1] === "File"))
      continue;
    const Icon = match[1] === "Image" ? ImageIcon : FileText;
    parts.push(
      <MessageText
        key={`text-${previous}`}
        text={entry.text.slice(previous, match.index)}
        plain
      />,
    );
    parts.push(
      <span
        key={match.index}
        title={file.name}
        className="mr-1.5 inline-flex items-center gap-1 rounded-full border border-current/10 bg-current/5 px-1.5 align-middle text-xs leading-5"
      >
        <Icon aria-hidden="true" className="size-3" />
        {t(match[1] === "Image" ? "imageToken" : "fileToken", {
          number: index,
        })}
      </span>,
    );
    previous = match.index + match[0].length;
  }
  return (
    <>
      {parts}
      <MessageText text={entry.text.slice(previous)} plain />
    </>
  );
}
