import { useTranslation } from "@inf.codes/i18n";
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  clamp,
  hitTest,
  type Point,
  type Region,
  region,
  relativePoint,
} from "./annotations";
import type { Annotations } from "./use-annotations";

export type Zoom = Point & { width: number; percent: number };
type Gesture = {
  id: number;
  start: Point;
  screen: Point;
  scroll?: Point;
};

function markStyle(mark: Region) {
  return {
    left: `${mark.x * 100}%`,
    top: `${mark.y * 100}%`,
    width: `${mark.width * 100}%`,
    height: `${mark.height * 100}%`,
  };
}

export function ImageStage({
  image,
  src,
  name,
  state,
  zoom,
  toggleZoom,
  pan,
  floating,
  onSwipe,
  onLoad,
  onError,
}: {
  image: RefObject<HTMLImageElement | null>;
  src: string;
  name: string;
  state?: Annotations;
  zoom?: Zoom;
  toggleZoom: (point?: Point) => void;
  pan: boolean;
  floating: boolean;
  onSwipe?: (step: -1 | 1) => void;
  onLoad: () => void;
  onError: () => void;
}) {
  const { t } = useTranslation("provider-activity");
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>(null);
  const [preview, setPreview] = useState<Region>();
  const [cursor, setCursor] = useState<Point>();
  const anchor = useRef<Point>(null);
  const selected = state?.selected;
  const active = useRef<HTMLSpanElement>(null);
  const drawing = !!state && !pan;
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !zoom) return;
    box.scrollLeft = box.scrollWidth * zoom.x - box.clientWidth / 2;
    box.scrollTop = box.scrollHeight * zoom.y - box.clientHeight / 2;
  }, [zoom]);
  useLayoutEffect(() => {
    if (zoom && selected !== undefined && selected >= 0)
      active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected, zoom]);

  function reset() {
    gesture.current = null;
    anchor.current = null;
    setPreview(undefined);
    setCursor(undefined);
  }
  function down(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || state?.saving) return;
    // A tap can synthesize a mouse press after pointerup. Keep it from
    // stealing focus back from the newly mounted note editor.
    if (drawing && event.pointerType === "touch") event.preventDefault();
    if (state?.editor && drawing) return state.input.current?.focus();
    const box = viewport.current;
    if (!box) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const screen = { x: event.clientX, y: event.clientY };
    reset();
    gesture.current = {
      id: event.pointerId,
      screen,
      start: relativePoint(screen, event.currentTarget.getBoundingClientRect()),
      scroll:
        !drawing && zoom ? { x: box.scrollLeft, y: box.scrollTop } : undefined,
    };
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    if (g.scroll && viewport.current) {
      viewport.current.scrollLeft = g.scroll.x + g.screen.x - event.clientX;
      viewport.current.scrollTop = g.scroll.y + g.screen.y - event.clientY;
    } else if (drawing) {
      const rect = event.currentTarget.getBoundingClientRect();
      setPreview(
        region(
          g.start,
          relativePoint({ x: event.clientX, y: event.clientY }, rect),
          rect,
        ),
      );
    }
  }
  function up(event: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    reset();
    const point = { x: event.clientX, y: event.clientY };
    if (!state || pan) {
      const dx = point.x - g.screen.x;
      const dy = point.y - g.screen.y;
      if (!pan && Math.hypot(dx, dy) < 5) toggleZoom(g.start);
      else if (
        !zoom &&
        event.pointerType === "touch" &&
        Math.abs(dx) > Math.max(50, Math.abs(dy) * 1.5)
      )
        onSwipe?.(dx < 0 ? 1 : -1);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const mark = region(g.start, relativePoint(point, rect), rect);
    const index = mark.width ? -1 : hitTest(state.notes, g.start, rect);
    if (index >= 0) state.select(index);
    else state.begin(mark);
  }
  function key(event: KeyboardEvent<HTMLButtonElement>) {
    if (!state || state.editor || state.saving || pan) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = cursor ?? { x: 0.5, y: 0.5 };
    if (event.key === "Escape" && (cursor || gesture.current)) {
      event.preventDefault();
      event.stopPropagation();
      return reset();
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat)
        state.begin(region(anchor.current ?? point, point, rect));
      return reset();
    }
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    anchor.current = event.shiftKey ? (anchor.current ?? point) : null;
    const step = event.altKey ? 1 : 12;
    const next = {
      x: clamp(
        point.x +
          (event.key === "ArrowRight"
            ? step
            : event.key === "ArrowLeft"
              ? -step
              : 0) /
            rect.width,
        0,
        1,
      ),
      y: clamp(
        point.y +
          (event.key === "ArrowDown"
            ? step
            : event.key === "ArrowUp"
              ? -step
              : 0) /
            rect.height,
        0,
        1,
      ),
    };
    setCursor(next);
    setPreview(anchor.current ? region(anchor.current, next, rect) : undefined);
  }

  return (
    <div
      ref={viewport}
      className={`pointer-events-auto scrollbar-hide min-h-0 max-w-full shadow-floating ${floating && !zoom ? "overflow-clip" : "overflow-auto overscroll-contain"}`}
    >
      <button
        type="button"
        aria-label={state ? t("annotations.keyboard") : name}
        className={`relative block select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${floating && !zoom ? "touch-pan-y" : "touch-none"} ${drawing ? "cursor-crosshair" : zoom ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={reset}
        onLostPointerCapture={() => {
          if (gesture.current) reset();
        }}
        onKeyDown={key}
        onClick={(event) => {
          if (!event.detail && !state) toggleZoom();
        }}
      >
        <img
          ref={image}
          alt={name}
          src={src}
          draggable={false}
          onLoad={onLoad}
          onError={onError}
          style={{ width: zoom?.width }}
          className={
            zoom
              ? "pointer-events-none block max-w-none"
              : "pointer-events-none block max-h-(--image-height) max-w-(--image-width) object-contain"
          }
        />
        {state?.visible.map((mark, i) => (
          <span
            key={i}
            className="pointer-events-none absolute inset-0"
            aria-hidden="true"
          >
            {!!mark.width && (
              <span
                style={markStyle(mark)}
                data-active={selected === i}
                className="absolute border-2 border-(--mark) bg-(--mark)/15 outline outline-white/80 -outline-offset-3 data-[active=true]:border-amber-300 data-[active=true]:outline-(--mark) data-[active=true]:bg-(--mark)/25"
              />
            )}
            <span
              ref={selected === i ? active : undefined}
              data-active={selected === i}
              style={{
                left: `clamp(12px, ${mark.x * 100}%, 100% - 12px)`,
                top: `clamp(12px, ${mark.y * 100}%, 100% - 12px)`,
              }}
              className="absolute grid size-[22px] -translate-1/2 place-items-center rounded-full border-2 border-white bg-(--mark) text-xs font-semibold text-white shadow-sm data-[active=true]:ring-2 data-[active=true]:ring-amber-300"
            >
              {i + 1}
            </span>
          </span>
        ))}
        {!!preview?.width && (
          <span
            style={markStyle(preview)}
            className="pointer-events-none absolute border-2 border-dashed border-(--mark) bg-(--mark)/20 outline outline-white/70 -outline-offset-3"
          />
        )}
        {cursor && (
          <span
            style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
            className="pointer-events-none absolute size-3 -translate-1/2 rounded-full border-2 border-white bg-(--mark)"
          />
        )}
      </button>
    </div>
  );
}
