import { useTranslation } from "@inf.codes/i18n";
import type { PromptEditorHandle } from "@inf.codes/ui/agents/prompt-editor";
import { FileText, LoaderCircle, Paperclip, X } from "lucide-react";
import {
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AttachmentPreview } from "../chat-renderer/image-preview";
import { imageUrl, inlineFile, type LocalFile } from "../chats/attachments";
import { type ChatSurface, type Draft, SurfaceContext } from "../chats/model";
import { droppedFiles, type FileError, prepareFiles } from "./files";
import { editFiles, insertFiles, removeFile } from "./inline-files";

function Thumbnail({
  file,
  index,
  disabled,
  remove,
}: {
  file: LocalFile;
  index: number;
  disabled: boolean;
  remove: () => void;
}) {
  const { t } = useTranslation("chat-composer");
  const url = useMemo(() => imageUrl(file), [file]);
  return (
    <li className="relative shrink-0">
      <AttachmentPreview
        name={file.project?.path ?? file.name}
        image={url}
        text={file.bytes}
        closeLabel={t("closePreview")}
        className="relative grid size-14 place-items-center overflow-hidden rounded-lg border border-foreground/10 bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {url ? (
          <img
            alt=""
            src={url}
            draggable={false}
            className="size-full object-cover object-top outline -outline-offset-1 outline-black/10 dark:outline-white/10"
          />
        ) : (
          <FileText
            className="mb-2 size-5 text-muted-foreground"
            aria-hidden="true"
          />
        )}
        <span className="absolute bottom-px left-px rounded-full bg-black/70 px-1 text-[10px] leading-3.5 text-white">
          #{index + 1}
        </span>
      </AttachmentPreview>
      <button
        type="button"
        disabled={disabled}
        className="absolute -top-2 -right-2 grid size-6 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring after:absolute after:-inset-1"
        aria-label={t("removeFile", { name: file.project?.path ?? file.name })}
        onClick={remove}
      >
        <span className="grid size-4.5 place-items-center rounded-full border border-foreground/10 bg-background text-muted-foreground hover:text-foreground">
          <X className="size-3" aria-hidden="true" />
        </span>
      </button>
    </li>
  );
}

export function useAttachments(
  wrapper: RefObject<HTMLDivElement | null>,
  nodeId: string,
  draft: Draft,
  update: ChatSurface["update"],
  recording: boolean,
) {
  const { t } = useTranslation("chat-composer");
  const editor = useRef<PromptEditorHandle>(null);
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const processing = useRef(false);
  const queue = useRef<File[]>([]);
  const [reading, setReading] = useState(false);
  const setPreparingFiles = useContext(SurfaceContext)?.setPreparingFiles;
  useLayoutEffect(() => {
    setPreparingFiles?.(reading);
    return () => setPreparingFiles?.(false);
  }, [reading, setPreparingFiles]);
  const [error, setError] = useState<FileError>();
  const [over, setOver] = useState(false);
  const files = draft.files ?? [];
  const locked =
    draft.status === "sending" ||
    draft.status === "unknownCreate" ||
    draft.status === "unknownSend";
  const available = !!nodeId && !locked && !recording;
  const position = useRef<number | null>(null);
  useLayoutEffect(() => {
    processing.current = false;
    queue.current = [];
    setReading(false);
    setOver(false);
    setError(undefined);
    return () => {
      revision.current++;
      position.current = null;
    };
  }, [nodeId]);

  function select(index: number) {
    position.current = index;
  }

  useLayoutEffect(() => {
    const at = position.current;
    if (at === null) return;
    position.current = null;
    editor.current?.focus({ preventScroll: true });
    editor.current?.setSelectionRange(at, at);
  }, [draft]);

  async function add(incoming: File[]) {
    if (!available || !incoming.length) return;
    queue.current.push(...incoming);
    if (processing.current) return;
    const generation = revision.current;
    processing.current = true;
    setReading(true);
    setError(undefined);
    let known = files;
    try {
      while (queue.current.length) {
        const batch = queue.current.splice(0);
        const added = await prepareFiles(batch, known);
        if (revision.current !== generation) return;
        // Someone may be typing while a large screenshot is being compressed.
        // Use the live caret and merge into the latest draft in one update.
        const start = editor.current?.selectionStart ?? draft.text.length;
        const end = editor.current?.selectionEnd ?? start;
        select(start + added.length);
        update((previous) =>
          previous.status === "sending"
            ? previous
            : insertFiles(previous, { start, end }, added),
        );
        known = [...known, ...added];
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        if (revision.current !== generation) return;
      }
    } catch (reason) {
      if (generation === revision.current) {
        const code = reason instanceof Error ? reason.message : "";
        setError(
          code === "fileLimit" || code === "fileType" ? code : "fileRead",
        );
      }
    } finally {
      if (generation === revision.current) {
        processing.current = false;
        queue.current = [];
        setReading(false);
      }
    }
  }

  const receive = useEffectEvent((list: File[]) => {
    void add(list);
  });
  useEffect(() => {
    const visible = () =>
      !!wrapper.current?.getClientRects().length &&
      !document.querySelector('[aria-modal="true"], [role="alertdialog"]');
    const paste = (event: ClipboardEvent) => {
      if (!available || !visible() || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof Element &&
        !wrapper.current?.contains(target) &&
        target.closest(
          'input,textarea,[contenteditable="true"],[role="textbox"],[role="dialog"]',
        )
      )
        return;
      const incoming = droppedFiles(event.clipboardData);
      if (!incoming.length) return;
      event.preventDefault();
      receive(incoming);
    };
    let depth = 0;
    const isFile = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!isFile(e)) return;
      e.preventDefault();
      depth++;
      if (available && visible()) setOver(true);
    };
    const drag = (e: DragEvent) => {
      if (!isFile(e)) return;
      e.preventDefault();
      if (e.dataTransfer)
        e.dataTransfer.dropEffect = available && visible() ? "copy" : "none";
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const reset = () => {
      depth = 0;
      setOver(false);
    };
    const drop = (e: DragEvent) => {
      reset();
      if (!isFile(e)) return;
      e.preventDefault();
      if (available && visible()) receive(droppedFiles(e.dataTransfer));
    };
    window.addEventListener("paste", paste, true);
    window.addEventListener("dragenter", enter, true);
    window.addEventListener("dragover", drag, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("dragend", reset, true);
    window.addEventListener("drop", drop, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("paste", paste, true);
      window.removeEventListener("dragenter", enter, true);
      window.removeEventListener("dragover", drag, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("dragend", reset, true);
      window.removeEventListener("drop", drop, true);
      window.removeEventListener("blur", reset);
    };
  }, [available, wrapper]);

  return {
    reading,
    select,
    editor,
    available,
    open: () => input.current?.click(),
    input: (
      <>
        <input
          ref={input}
          hidden
          multiple
          type="file"
          disabled={!available}
          aria-label={t("addFiles")}
          onChange={(event) => {
            const incoming = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            void add(incoming);
          }}
        />
        {error && (
          <div
            role="alert"
            className="mb-1 flex items-center justify-between gap-2 text-xs text-destructive"
          >
            {t(error)}
            <button
              type="button"
              aria-label={t("dismiss")}
              className="p-1"
              onClick={() => setError(undefined)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </>
    ),
    props: {
      tokens: files.map((file, i) => ({
        id: file.id,
        image: file.mimeType !== "text/plain",
        label: file.project
          ? `#${i + 1} ${files.some((other) => other !== file && other.name === file.name) ? file.project.path : file.name}`
          : t(file.mimeType === "text/plain" ? "fileToken" : "imageToken", {
              number: i + 1,
            }),
      })),
      onEdit: (text: string, ids: string[]) => {
        if (locked) return;
        if (!ids.length) select(editor.current?.selectionStart ?? text.length);
        update((previous) => editFiles(previous, text, ids));
      },
      preview: (
        <>
          {over && (
            <div
              role="status"
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] border border-dashed border-foreground/40 bg-background/95 text-(length:--text-ui)"
            >
              <Paperclip aria-hidden="true" className="size-4" />
              {t("dropFiles")}
            </div>
          )}
          {!!files.length && (
            <ul
              className="scrollbar-hide -mt-1 flex max-w-full gap-2 overflow-x-auto overscroll-contain px-2 pt-2 pb-1"
              aria-label={t("attachments")}
            >
              {files.map((file, index) => (
                <Thumbnail
                  key={file.id}
                  file={file}
                  index={index}
                  disabled={locked || reading}
                  remove={() => {
                    const at =
                      editor.current?.selectionStart ?? draft.text.length;
                    const count =
                      draft.text.slice(0, at).split(inlineFile).length - 1;
                    select(at - (index < count ? 1 : 0));
                    setError(undefined);
                    update((previous) => removeFile(previous, index));
                  }}
                />
              ))}
            </ul>
          )}
          {reading ? (
            <p
              role="status"
              className="inline-flex items-center gap-1 px-2 text-xs text-muted-foreground"
            >
              <LoaderCircle className="size-3 animate-spin" />
              {t("preparingFiles")}
            </p>
          ) : (
            files.some((file) => file.resized) && (
              <p className="px-2 text-xs text-muted-foreground">
                {t("resized")}
              </p>
            )
          )}
        </>
      ),
    },
  };
}
