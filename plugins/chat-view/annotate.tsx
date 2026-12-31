import undo from "@iconify-icons/ph/arrow-counter-clockwise";
import fit from "@iconify-icons/ph/arrows-in";
import save from "@iconify-icons/ph/download-simple";
import minus from "@iconify-icons/ph/magnifying-glass-minus";
import plus from "@iconify-icons/ph/magnifying-glass-plus";
import pencil from "@iconify-icons/ph/pencil-simple";
import { Button } from "@inf.codes/ui/components/button";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { type Attachment, errorMessage, Icon } from "@inf.codes/ui-runtime";
import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { Action, compose, download } from "./actions";

type Point = { x: number; y: number };
type Region = Point & { width: number; height: number };
type Note = Region & { text: string };
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function position(e: PointerEvent<HTMLElement>): Point {
  const bounds = e.currentTarget.getBoundingClientRect();
  return {
    x: clamp((e.clientX - bounds.left) / bounds.width),
    y: clamp((e.clientY - bounds.top) / bounds.height),
  };
}
function region(a: Point, b = a): Region {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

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
      ctx.fillStyle = "rgba(57,100,235,.16)";
      ctx.strokeStyle = "#315bde";
      ctx.fillRect(note.x * w, note.y * h, note.width * w, note.height * h);
      ctx.strokeRect(note.x * w, note.y * h, note.width * w, note.height * h);
    }
    ctx.font = "bold " + 1.2 * r + "px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    notes.forEach((note, i) => {
      const x = Math.min(w - r, Math.max(r, note.x * w));
      const y = Math.min(h - r, Math.max(r, note.y * h));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "#315bde";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.fillText(String(i + 1), x, y, r * 1.6);
    });
    const mime = "image/" + type;
    const data = canvas.toDataURL(mime, 0.89).split(",")[1];
    if (
      data &&
      (data.length * 3) / 4 -
        (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) <=
        budget
    )
      return {
        name:
          "annotated-" + name.replace(/\.[^.]*$/, "").slice(0, 90) + "." + type,
        mime,
        data,
      };
  }
  throw Error(
    "The marked image doesn’t fit this draft. Make room and try again.",
  );
}

function Marker({ mark, index }: { mark: Region; index: number }) {
  return (
    <span
      aria-hidden="true"
      className={
        "pointer-events-none absolute " +
        (mark.width && mark.height
          ? "border-2 border-blue-600 bg-blue-500/15"
          : "")
      }
      style={{
        left: mark.x * 100 + "%",
        top: mark.y * 100 + "%",
        width: mark.width * 100 + "%",
        height: mark.height * 100 + "%",
      }}
    >
      <span className="absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-blue-600 text-[12px] font-semibold text-white ring-1 ring-white">
        {index + 1}
      </span>
    </span>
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
  const image = useRef<HTMLImageElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const fitWidth = useRef(0);
  const center = useRef<Point>({ x: 0.5, y: 0.5 });
  const dragging = useRef<Point>(undefined);
  function resize(next: number) {
    const node = viewport.current;
    if (!node || !image.current?.naturalWidth) return;
    if (zoom === 1)
      fitWidth.current = image.current.getBoundingClientRect().width;
    center.current = {
      x: (node.scrollLeft + node.clientWidth / 2) / node.scrollWidth,
      y: (node.scrollTop + node.clientHeight / 2) / node.scrollHeight,
    };
    setZoom(next);
  }
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || zoom === 1) return;
    node.scrollLeft =
      center.current.x * node.scrollWidth - node.clientWidth / 2;
    node.scrollTop =
      center.current.y * node.scrollHeight - node.clientHeight / 2;
  }, [zoom]);
  const start = useRef<Point>(undefined);
  const [area, select] = useState<Region>();
  const [drawing, toggle] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [past, setPast] = useState<Note[][]>([]);
  const [editor, edit] = useState<{ index: number; note: Note }>();
  const [error, setError] = useState("");
  const [cursor, move] = useState<Point>();
  const [anchor, setAnchor] = useState<Point>();
  function change(next: Note[]) {
    setPast([...past.slice(-30), notes]);
    setNotes(next);
    setError("");
    edit(undefined);
  }
  function begin(r: Region, index = notes.length) {
    if (index >= 50) return;
    edit({ index, note: { ...r, text: notes[index]?.text ?? "" } });
    select(undefined);
    move(undefined);
    setAnchor(undefined);
  }
  function accept() {
    if (!editor?.note.text.trim()) return;
    const next = [...notes];
    next[editor.index] = { ...editor.note, text: editor.note.text.trim() };
    change(next);
  }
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
          "[Image #1] Notes on " + file.name,
          ...notes.map((n, i) => i + 1 + ". " + n.text),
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
  return (
    <>
      <div
        data-image-viewport=""
        ref={viewport}
        className="flex max-h-[50dvh] min-w-0 items-start overflow-auto overscroll-contain"
        style={{ cursor: !drawing && zoom > 1 ? "grab" : undefined }}
        onPointerDown={(e) => {
          if (
            drawing ||
            zoom === 1 ||
            e.pointerType !== "mouse" ||
            e.button !== 0
          )
            return;
          dragging.current = {
            x: e.clientX + e.currentTarget.scrollLeft,
            y: e.clientY + e.currentTarget.scrollTop,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragging.current) return;
          e.currentTarget.scrollLeft = dragging.current.x - e.clientX;
          e.currentTarget.scrollTop = dragging.current.y - e.clientY;
        }}
        onLostPointerCapture={() => {
          dragging.current = undefined;
        }}
      >
        <Button
          type="button"
          variant="ghost"
          aria-label="Image canvas"
          disabled={!drawing || !!editor || notes.length >= 50}
          className="relative mx-auto h-auto min-h-0 max-w-full shrink-0 rounded-none p-0 disabled:opacity-100"
          style={{
            width: zoom > 1 ? fitWidth.current * zoom : undefined,
            maxWidth: zoom > 1 ? "none" : undefined,
            touchAction: drawing ? "none" : "auto",
            cursor: drawing ? "crosshair" : "default",
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            start.current = position(e);
            e.currentTarget.setPointerCapture(e.pointerId);
            select(region(start.current));
          }}
          onPointerMove={(e) => {
            if (start.current && e.isPrimary)
              select(region(start.current, position(e)));
          }}
          onPointerCancel={() => {
            start.current = undefined;
            select(undefined);
          }}
          onPointerUp={(e) => {
            if (!start.current || !e.isPrimary) return;
            const mark = region(start.current, position(e));
            begin(
              mark.width > 0.01 && mark.height > 0.01
                ? mark
                : region(start.current),
            );
            start.current = undefined;
          }}
          onKeyDown={(e) => {
            const current = cursor ?? { x: 0.5, y: 0.5 };
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              begin(region(anchor ?? current, current));
              return;
            }
            if (!e.key.startsWith("Arrow")) return;
            e.preventDefault();
            const next = { ...current };
            const pixel = e.altKey;
            const x = pixel ? 1 / (image.current?.naturalWidth || 1) : 0.025;
            const y = pixel ? 1 / (image.current?.naturalHeight || 1) : 0.025;
            if (e.key === "ArrowLeft") next.x = clamp(next.x - x);
            if (e.key === "ArrowRight") next.x = clamp(next.x + x);
            if (e.key === "ArrowUp") next.y = clamp(next.y - y);
            if (e.key === "ArrowDown") next.y = clamp(next.y + y);
            const view = viewport.current;
            if (view && zoom > 1) {
              view.scrollLeft =
                next.x * view.scrollWidth - view.clientWidth / 2;
              view.scrollTop =
                next.y * view.scrollHeight - view.clientHeight / 2;
            }
            const first = e.shiftKey ? (anchor ?? current) : undefined;
            setAnchor(first);
            move(next);
            select(region(first ?? next, next));
          }}
        >
          <img
            ref={image}
            alt={file.name}
            src={"data:" + file.mime + ";base64," + file.data}
            draggable={false}
            className={
              "pointer-events-none block max-w-full select-none " +
              (zoom > 1 ? "w-full" : "max-h-[50dvh]")
            }
          />
          {notes.map((note, i) => (
            <Marker
              key={i + ":" + note.x + ":" + note.y}
              mark={note}
              index={i}
            />
          ))}
          {area && <Marker mark={area} index={notes.length} />}
          {editor && editor.index === notes.length && (
            <Marker mark={editor.note} index={editor.index} />
          )}
        </Button>
      </div>
      <div className="flex items-center justify-center gap-1">
        <Action
          glyph={minus}
          label="Zoom out"
          disabled={zoom === 1}
          onClick={() => resize(zoom / 2)}
        />
        <span className="w-12 text-center text-xs text-dim tabular-nums">
          {zoom === 1 ? "Fit" : zoom + "×"}
        </span>
        <Action
          glyph={plus}
          label="Zoom in"
          disabled={zoom === 8}
          onClick={() => resize(zoom * 2)}
        />
        <Action
          glyph={fit}
          label="Fit image"
          disabled={zoom === 1}
          onClick={() => resize(1)}
        />
      </div>
      {drawing && (
        <div className="min-w-0 space-y-2">
          {editor ? (
            <form
              className="flex flex-wrap items-center justify-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                accept();
              }}
            >
              <Textarea
                className="w-full min-w-0 max-[721px]:text-[16px]"
                value={editor.note.text}
                aria-label="Annotation"
                placeholder="Describe this area"
                ref={(el) => {
                  el?.focus();
                }}
                maxLength={1024}
                onChange={(e) =>
                  edit({
                    ...editor,
                    note: { ...editor.note, text: e.target.value },
                  })
                }
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    accept();
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    edit(undefined);
                  }
                }}
              />
              <Button
                type="button"
                variant="ghost"
                onClick={() => edit(undefined)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!editor.note.text.trim()}>
                Save note
              </Button>
            </form>
          ) : (
            <p className="text-[13px] text-dim">
              {notes.length >= 50
                ? "Maximum of 50 notes reached."
                : "Tap a point or drag a rectangle. Use arrow keys and Enter to mark a point."}
            </p>
          )}
          {notes.map((note, i) => (
            <div key={i + ":" + note.text} className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={!!editor}
                className="h-auto min-w-0 flex-1 justify-start py-1 text-left whitespace-pre-wrap wrap-anywhere"
                onClick={() => begin(note, i)}
              >
                {i + 1}. {note.text}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!!editor}
                aria-label={"Remove note " + (i + 1)}
                onClick={() => change(notes.filter((_, index) => index !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Action
          glyph={save}
          label="Download image"
          disabled={!!editor}
          onClick={() => finish(false)}
        />
        {!archived &&
          (!drawing ? (
            <Button onClick={() => toggle(true)}>
              <Icon glyph={pencil} size={15} />
              Annotate
            </Button>
          ) : (
            <>
              <Action
                glyph={undo}
                label="Undo annotation"
                disabled={!past.length || !!editor}
                onClick={() => {
                  setNotes(past.at(-1) ?? []);
                  setPast(past.slice(0, -1));
                }}
              />
              <Button
                variant="ghost"
                disabled={!notes.length || !!editor}
                onClick={() => change([])}
              >
                Clear
              </Button>
              <Button
                disabled={!notes.length || !!editor}
                onClick={() => finish(true)}
              >
                Add to draft
              </Button>
            </>
          ))}
      </div>
    </>
  );
}
