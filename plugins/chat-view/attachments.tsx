import fileIcon from "@iconify-icons/ph/file-text";
import image from "@iconify-icons/ph/image";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  type Attachment,
  type AttachmentPreviewProps,
  errorMessage,
  Icon,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { Copy } from "./actions";
import { ImagePreview } from "./annotate";
import { Equation } from "./math";
import { formulas } from "./math-source";

type Dispatch = ReturnType<typeof useCore>["query"];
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

export const AnnotatedText = memo(function AnnotatedText({
  text,
  attachments,
}: {
  text: string;
  attachments?: Turn["attachments"];
}) {
  const annotations = formulas(text).map(({ start, end, body, display }) => ({
    start,
    end,
    content: (
      <Equation
        key={start}
        body={body}
        display={display}
        source={text.slice(start, end)}
      />
    ),
  }));
  for (const match of text.matchAll(/\[(Image|File) #([1-9]\d?)\]/g)) {
    const index = Number(match[2]);
    const file = attachments?.[index - 1];
    if (!file || (file.mime === "text/plain") !== (match[1] === "File"))
      continue;
    const glyph = match[1] === "Image" ? image : fileIcon;
    annotations.push({
      start: match.index,
      end: match.index + match[0].length,
      content: (
        <span
          key={match.index}
          title={file.name}
          className="mr-1.5 inline-flex items-center gap-1 rounded-full border border-current/10 bg-current/5 px-1.5 align-middle text-xs leading-5"
        >
          <Icon glyph={glyph} size={12} />
          {match[1]} #{index}
        </span>
      ),
    });
  }
  let offset = 0;
  const children: ReactNode[] = [];
  for (const mark of annotations.sort((a, b) => a.start - b.start)) {
    if (mark.start < offset) continue;
    children.push(text.slice(offset, mark.start), mark.content);
    offset = mark.end;
  }
  return (
    <>
      {children}
      {text.slice(offset)}
    </>
  );
});

const images = new Set(["image/png", "image/jpeg", "image/webp"]);
const chunkSize = 1024 * 1024;
const imageLimit = 24 * chunkSize;
const maxImages = 16;
const unavailable = "Attachment is unavailable or has changed.";

async function loadImageChunks(
  query: Dispatch,
  turn: Turn,
  signal?: AbortSignal,
): Promise<Attachment[]> {
  const refs = turn.images;
  if (!Array.isArray(refs) || !refs.length || refs.length > maxImages)
    throw Error(unavailable);
  const files: Attachment[] = [];
  let remaining = imageLimit;
  // Every non-final chunk is full. Allow one final chunk per image.
  let calls = imageLimit / chunkSize + refs.length;
  for (const [index, ref] of refs.entries()) {
    if (
      typeof ref?.name !== "string" ||
      !ref.name.trim() ||
      ref.name.length > 512 ||
      /[\\/]/.test(ref.name) ||
      !images.has(ref.mime)
    )
      throw Error(unavailable);
    const pieces: string[] = [];
    for (let offset = 0; ; offset += chunkSize) {
      signal?.throwIfAborted();
      if (!remaining || calls <= 0) throw Error(unavailable);
      calls--;
      const result = await query<(Attachment & { more: boolean })[]>(
        "plugin.call",
        {
          plugin: "inf.conversation",
          method: "attachments",
          params: { turnId: turn.id, output: true, index, offset },
        },
      );
      if (!Array.isArray(result) || result.length !== 1)
        throw Error(unavailable);
      const chunk = result[0];
      if (
        chunk?.name !== ref.name ||
        chunk.mime !== ref.mime ||
        typeof chunk.more !== "boolean" ||
        typeof chunk.data !== "string" ||
        !chunk.data.length ||
        chunk.data.length % 4 !== 0 ||
        chunk.data.length > Math.min(remaining, chunkSize) ||
        (chunk.more && chunk.data.length !== chunkSize) ||
        /[^A-Za-z0-9+/]/.test(
          chunk.more ? chunk.data : chunk.data.replace(/={1,2}$/, ""),
        )
      )
        throw Error(unavailable);
      remaining -= chunk.data.length;
      pieces.push(chunk.data);
      if (!chunk.more) break;
    }
    files.push({ name: ref.name, mime: ref.mime, data: pieces.join("") });
  }
  return files;
}

export async function loadFiles(
  query: Dispatch,
  turn: Turn,
  output: boolean,
  signal?: AbortSignal,
) {
  if (output && turn.imagesChunked) return loadImageChunks(query, turn, signal);
  const result = await query<Attachment[]>("plugin.call", {
    plugin: "inf.conversation",
    method: "attachments",
    params: output ? { turnId: turn.id, output } : { turnId: turn.id },
  });
  const refs = output ? turn.images : turn.attachments;
  if (
    result.length !== refs?.length ||
    result.some(
      (file, i) =>
        file.name !== refs[i].name ||
        file.mime !== refs[i].mime ||
        typeof file.data !== "string" ||
        (!images.has(file.mime) && file.mime !== "text/plain"),
    )
  )
    throw Error(unavailable);
  return result;
}

function TextPreview({ file }: { file: Attachment }) {
  const { t: tr } = useI18n("ui");
  const text = useMemo(() => {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)),
      );
    } catch {
      return undefined;
    }
  }, [file]);
  return (
    <DialogContent className="grid-cols-[minmax(0,1fr)] gap-3 p-4 sm:max-w-[min(90vw,860px)]">
      <DialogTitle className="truncate pr-8">{file.name}</DialogTitle>
      {text === undefined ? (
        <p role="alert">{tr("Couldn’t open this file as UTF-8 text.")}</p>
      ) : (
        <>
          <pre className="m-0 max-h-[60dvh] overflow-auto overscroll-contain rounded-xl bg-subtle p-3 font-mono text-[13px] leading-5 whitespace-pre-wrap wrap-anywhere">
            {text}
          </pre>
          <div className="flex justify-end">
            <Copy label={tr("Copy attachment")} text={text} />
          </div>
        </>
      )}
    </DialogContent>
  );
}

export function AttachmentPreview({
  file,
  chatId,
  close,
  archived,
}: AttachmentPreviewProps & { archived?: boolean }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {file.mime === "text/plain" ? (
        <TextPreview file={file} />
      ) : (
        <ImagePreview
          file={file}
          chatId={chatId}
          close={close}
          archived={archived}
        />
      )}
    </Dialog>
  );
}

export function Files({
  turn,
  archived,
  output,
}: {
  turn: Turn;
  archived?: boolean;
  output: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { query } = useCore();
  const [preview, setPreview] = useState<Attachment>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const items = output ? turn.images : turn.attachments;
  const thumbnail = useVisibleDownload<HTMLDivElement, Attachment[]>(
    query,
    !!items?.some((item) => images.has(item.mime)),
    (signal) => loadFiles(query, turn, output, signal),
  );
  if (!items?.length) return null;
  const loading = output && !thumbnail.content && !thumbnail.failed;
  async function show(index: number) {
    setBusy(true);
    setError("");
    try {
      const files = thumbnail.content ?? (await loadFiles(query, turn, output));
      setPreview(files[index]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      ref={thumbnail.ref}
      className={`flex max-w-full flex-wrap gap-1.5 ${output ? "mt-2 justify-start" : "justify-end"}`}
    >
      {items.map((item, index) => (
        <Button
          key={`${index}:${item.name}`}
          variant="outline"
          size="sm"
          aria-label={item.name}
          title={item.name}
          className={
            "relative min-w-0 gap-1.5 overflow-hidden rounded-xl border border-foreground/10 bg-foreground/5 text-xs outline-none hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring " +
            (output
              ? "size-52 max-w-full"
              : images.has(item.mime)
                ? "h-24 w-32 max-w-full sm:h-32 sm:w-44"
                : "h-12 max-w-52 px-3")
          }
          disabled={busy || loading}
          aria-busy={loading}
          onClick={() => show(index)}
        >
          {images.has(item.mime) ? (
            <>
              {thumbnail.content ? (
                <img
                  draggable={false}
                  src={
                    "data:" +
                    item.mime +
                    ";base64," +
                    thumbnail.content[index].data
                  }
                  className={`absolute inset-0 size-full outline -outline-offset-1 outline-black/10 dark:outline-white/10 ${output ? "object-contain" : "object-cover object-top"}`}
                  alt=""
                />
              ) : (
                <Icon glyph={image} size={18} />
              )}
              <span className="absolute bottom-1 left-1 rounded-full bg-black/70 px-1.5 py-px text-xs text-white">
                #{index + 1}
              </span>
            </>
          ) : (
            <>
              <Icon glyph={fileIcon} size={16} />
              <span className="truncate">{item.name}</span>
            </>
          )}
        </Button>
      ))}
      {output && thumbnail.failed && !busy && (
        <Button size="sm" variant="outline" onClick={thumbnail.retry}>
          {tr("Retry preview")}
        </Button>
      )}
      {(busy || loading) && (
        <span role="status" className="text-[12px] text-dim">
          {tr("Loading…")}
        </span>
      )}
      {error && (
        <p role="alert" className="w-full text-[13px] text-danger">
          {error}
        </p>
      )}
      {preview && (
        <AttachmentPreview
          file={preview}
          chatId={turn.chatId}
          close={() => setPreview(undefined)}
          archived={archived}
        />
      )}
    </div>
  );
}
