import { Button } from "@inf.codes/ui/components/button";
import {
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  Check,
  Copy,
  Download,
  Expand,
  Hand,
  MessageSquare,
  X,
  ZoomIn,
  ZoomOut,
} from "@inf.codes/ui/components/icons";
import { useSwipeDown } from "@inf.codes/ui/hooks/use-swipe-down";
import { type Attachment, errorMessage, useI18n } from "@inf.codes/ui-runtime";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { compose, download } from "./actions";
import { AnnotationPanel, annotationAction } from "./annotation-panel";
import { type Note, type Point, useAnnotations } from "./annotations";
import { ImageStage, type Zoom } from "./image-stage";

const controlSize = "size-9 max-md:size-10 pointer-coarse:size-10";

/** Render onto a separate bounded canvas. Only the copy enters a new draft. */
function markedImage(
  image: HTMLImageElement,
  notes: Note[],
  name: string,
  budget: number,
): Attachment {
  if (budget <= 0) throw Error("The composer has no space for another image.");
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || !height) throw Error("Wait for the image to load.");
  const scale = Math.min(
    4096 / Math.max(width, height),
    Math.sqrt(12_000_000 / (width * height)),
    Math.max(1, 48 / Math.min(width, height)),
  );
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Unable to mark this image.");
  for (const [type, resize] of [
    ["png", 1],
    ["jpeg", 1],
    ["jpeg", 0.6],
    ["jpeg", 0.35],
    ["jpeg", 0.2],
  ] as const) {
    const w = Math.max(1, Math.floor(width * scale * resize));
    const h = Math.max(1, Math.floor(height * scale * resize));
    canvas.width = w;
    canvas.height = h;
    if (type === "jpeg") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(image, 0, 0, w, h);
    const r = Math.max(8, Math.min(Math.max(w, h) / 60, Math.min(w, h) / 4));
    ctx.lineWidth = Math.max(2, r / 5);
    for (const note of notes) {
      if (!note.width || !note.height) continue;
      ctx.fillStyle = "rgba(40,81,202,.16)";
      ctx.strokeStyle = "#2851ca";
      ctx.fillRect(note.x * w, note.y * h, note.width * w, note.height * h);
      ctx.strokeRect(note.x * w, note.y * h, note.width * w, note.height * h);
    }
    ctx.font = `bold ${1.2 * r}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    notes.forEach((note, i) => {
      const x = Math.min(w - r, Math.max(r, note.x * w));
      const y = Math.min(h - r, Math.max(r, note.y * h));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "#2851ca";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.fillText(String(i + 1), x, y, r * 1.6);
    });
    const mime = `image/${type}`;
    const data = canvas.toDataURL(mime, 0.89).split(",")[1];
    if (
      data &&
      (data.length * 3) / 4 -
        (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) <=
        budget
    )
      return {
        name: `annotated-${name.replace(/\.[^.]*$/, "").slice(0, 90)}.${type}`,
        mime,
        data,
      };
  }
  throw Error(
    "The marked image doesn’t fit this draft. Make room and try again.",
  );
}

export function ImagePreview({
  file,
  chatId,
  archived,
  close,
}: {
  file: Attachment;
  chatId: string;
  archived?: boolean;
  close: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const image = useRef<HTMLImageElement>(null);
  const state = useAnnotations();
  const { notes, editor, setError } = state;
  const [annotating, setAnnotating] = useState(false);
  const [zoom, setZoom] = useState<Zoom>();
  const [pan, setPan] = useState(false);
  const swipe = useSwipeDown(!zoom && !annotating ? close : undefined);
  const [loaded, setLoaded] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const ready = loaded === "ready";
  const [copy, setCopy] = useState<"idle" | "copying" | "copied" | "failed">(
    "idle",
  );
  const canCopy =
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function";
  const name = file.name;
  const src = `data:${file.mime};base64,${file.data}`;

  function finish(asDraft: boolean) {
    if (!image.current) return;
    try {
      const detail = { chatId, remaining: 1_800_000 };
      if (asDraft)
        window.dispatchEvent(new CustomEvent("inf:compose-budget", { detail }));
      const copy = notes.length
        ? markedImage(
            image.current,
            notes,
            file.name,
            Math.min(1_800_000, detail.remaining),
          )
        : file;
      if (asDraft) {
        const text = [
          `[Image #1] Notes on ${file.name}`,
          ...notes.map((n, i) => `${i + 1}. ${n.text}`),
        ].join("\n");
        if ([...text].length > 4096)
          throw Error("Shorten the notes to fit the message.");
        compose(chatId, text, [copy]);
        close();
      } else {
        const bytes = Uint8Array.from(atob(copy.data), (c) => c.charCodeAt(0));
        download(new Blob([bytes], { type: copy.mime }), copy.name);
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  useEffect(() => {
    if (copy !== "failed" && copy !== "copied") return;
    const timer = setTimeout(() => setCopy("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyImage() {
    const source = image.current;
    if (!source || copy === "copying") return;
    setCopy("copying");
    try {
      // Supply the promise during the gesture to retain WebKit activation.
      const png = new Promise<Blob>((resolve, reject) => {
        if (file.mime === "image/png") {
          const bytes = Uint8Array.from(atob(file.data), (c) =>
            c.charCodeAt(0),
          );
          return resolve(new Blob([bytes], { type: "image/png" }));
        }
        const canvas = document.createElement("canvas");
        const scale = Math.min(
          1,
          4096 / Math.max(source.naturalWidth, source.naturalHeight),
        );
        canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) return reject(new Error("Cannot copy image"));
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) =>
            blob ? resolve(blob) : reject(new Error("Cannot copy image")),
          "image/png",
        );
      });
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": png }),
      ]);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  function resize(level: number, point?: Point) {
    const source = image.current;
    if (!source || !ready || level > 8) return;
    if (level <= 1) {
      setPan(false);
      return setZoom(undefined);
    }
    const rect = source.getBoundingClientRect();
    const viewport = source.closest("[data-image-viewport]");
    if (!rect.width || !rect.height || !viewport) return;
    const width = (rect.width * level) / (zoom?.level ?? 1);
    setZoom({
      level,
      width,
      percent: Math.round((width * 100) / source.naturalWidth),
      x:
        point?.x ??
        (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth,
      y:
        point?.y ??
        (viewport.scrollTop + viewport.clientHeight / 2) /
          viewport.scrollHeight,
    });
  }

  function key(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (editor) state.cancel();
      else close();
      return;
    }
    if (editor || event.repeat || !ready || event.altKey) return;
    if (event.ctrlKey || event.metaKey) {
      if (annotating && event.code === "KeyZ" && !event.shiftKey) {
        event.preventDefault();
        state.revert();
      }
    } else if (event.code === "KeyC" && !annotating && !archived) {
      event.preventDefault();
      setAnnotating(true);
    } else if (["+", "=", "-", "0"].includes(event.key)) {
      event.preventDefault();
      resize(
        event.key === "0"
          ? 1
          : (zoom?.level ?? 1) * (event.key === "-" ? 0.5 : 2),
      );
    }
  }

  const notice =
    loaded === "failed"
      ? "Couldn’t open image."
      : copy === "copied"
        ? "Image copied"
        : copy === "failed"
          ? "Couldn’t copy image."
          : !annotating
            ? state.error
            : "";
  const action = !annotating
    ? "Annotate"
    : notes.length
      ? "Add to draft"
      : "Done";
  const picture = (
    <div className="relative flex max-h-[100cqh] min-h-0 min-w-0 max-w-(--image-width) flex-col items-center gap-3">
      <ImageStage
        image={image}
        src={src}
        name={name}
        state={annotating ? state : undefined}
        zoom={zoom}
        toggleZoom={(point) => resize(zoom ? 1 : 2, point)}
        pan={pan}
        onLoad={() => setLoaded("ready")}
        onError={() => setLoaded("failed")}
      />
      <div
        onTouchStart={(event) => event.stopPropagation()}
        className={
          "flex max-w-full shrink-0 items-center gap-0.5 rounded-2xl bg-popover/95 p-1 text-popover-foreground shadow-floating ring-1 ring-foreground/10 " +
          (editor ? "max-md:[@media(max-height:580px)]:hidden" : "")
        }
      >
        {zoom && (
          <>
            <Button
              type="button"
              className={controlSize}
              variant="ghost"
              size="icon"
              aria-label={tr("Zoom out")}
              title={tr("Zoom out")}
              onClick={() => resize(zoom.level / 2)}
            >
              <ZoomOut />
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-9 max-md:h-10 px-2"
              title={tr("Fit image")}
              aria-label={tr("Fit image")}
              onClick={() => resize(1)}
            >
              <Expand />
              <span className="text-xs tabular-nums max-md:hidden pointer-coarse:hidden">
                {zoom.percent}%
              </span>
            </Button>
          </>
        )}
        <Button
          type="button"
          className={controlSize}
          variant="ghost"
          size="icon"
          aria-label={tr("Zoom in")}
          title={tr("Zoom in")}
          disabled={!ready || zoom?.level === 8}
          onClick={() => resize((zoom?.level ?? 1) * 2)}
        >
          <ZoomIn />
        </Button>
        {annotating && zoom && (
          <Button
            type="button"
            className={controlSize}
            variant={pan ? "secondary" : "ghost"}
            size="icon"
            aria-label={tr("Pan image")}
            title={tr("Pan image")}
            aria-pressed={pan}
            onClick={() => setPan(!pan)}
          >
            <Hand />
          </Button>
        )}
        {!archived && (
          <Button
            type="button"
            variant={annotating ? "default" : "ghost"}
            className={
              "h-9 max-md:h-10 pointer-coarse:h-10 max-sm:px-2 " +
              (annotating ? annotationAction : "")
            }
            disabled={!ready || !!editor}
            onClick={() =>
              annotating
                ? notes.length
                  ? finish(true)
                  : setAnnotating(false)
                : setAnnotating(true)
            }
            aria-label={action}
            aria-keyshortcuts={annotating ? undefined : "C"}
          >
            <MessageSquare className={zoom ? "max-sm:hidden" : ""} />
            {action}
            {!annotating && (
              <kbd className="rounded bg-current/10 px-1.5 py-0.5 font-sans text-xs max-md:hidden pointer-coarse:hidden">
                C
              </kbd>
            )}
          </Button>
        )}
        <span className="mx-0.5 h-5 w-px bg-foreground/10" />
        {canCopy && (
          <Button
            type="button"
            className={zoom ? `${controlSize} max-[375px]:hidden` : controlSize}
            variant="ghost"
            size="icon"
            title={tr("Copy image")}
            aria-label={tr("Copy image")}
            disabled={!ready || copy === "copying"}
            aria-busy={copy === "copying"}
            onClick={copyImage}
          >
            {copy === "copied" ? <Check /> : <Copy />}
          </Button>
        )}
        <Button
          type="button"
          className={controlSize}
          variant="ghost"
          size="icon"
          title={tr("Download image")}
          aria-label={tr("Download image")}
          disabled={!!editor}
          onClick={() => finish(false)}
        >
          <Download />
        </Button>
        {!annotating && (
          <Button
            type="button"
            className={controlSize}
            variant="ghost"
            size="icon"
            aria-label={tr("Close image")}
            title={tr("Close image")}
            onClick={close}
          >
            <X />
          </Button>
        )}
      </div>
      <div
        role="status"
        className="pointer-events-none absolute bottom-16 left-1/2 w-max max-w-full -translate-x-1/2 rounded-xl bg-foreground px-3 py-1.5 text-center text-xs text-background shadow-sm empty:hidden"
      >
        {notice}
      </div>
    </div>
  );

  return (
    <DialogContent
      showCloseButton={false}
      onKeyDown={key}
      onClick={(event) => {
        if (
          !annotating &&
          event.target instanceof Element &&
          !event.target.closest("button, a")
        )
          close();
      }}
      className="h-dvh max-h-none max-w-none grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden rounded-none bg-black/30 p-1 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-foreground ring-0 motion-reduce:animate-none sm:max-w-none sm:px-4"
    >
      <div
        {...swipe}
        className={`flex min-h-0 min-w-0 items-center justify-center [container-type:size] [--mark:#2851ca] ${!zoom && !annotating ? "touch-none" : ""}`}
      >
        <DialogTitle dir="auto" className="sr-only">
          {name}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {tr("Swipe down to close. Tap to zoom, then drag to pan.")}
        </DialogDescription>
        <div
          className={`flex max-h-full w-full items-center justify-center gap-3 max-md:flex-col [--image-width:100cqw] [--image-height:calc(100cqh-4rem)] ${annotating ? "[--notes-width:clamp(17rem,30cqw,22rem)] md:[--image-width:calc(100cqw-var(--notes-width)-0.75rem)] max-md:[--image-height:calc(57cqh-4.75rem)] md:items-start" : ""} ${editor ? "max-md:[@media(max-height:580px)]:[--image-height:calc(100cqh-12rem)]" : ""}`}
        >
          {picture}
          {annotating && <AnnotationPanel state={state} finish={close} />}
        </div>
      </div>
    </DialogContent>
  );
}
