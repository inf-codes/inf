import previous from "@iconify-icons/ph/caret-left";
import next from "@iconify-icons/ph/caret-right";
import zoomOut from "@iconify-icons/ph/magnifying-glass-minus";
import zoomIn from "@iconify-icons/ph/magnifying-glass-plus";
import close from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Icon, useI18n } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import type { Entry } from "./catalog";
import { imageUrl, localizedScreens } from "./previews";

type Shot = { src: string; alt: string };
export function Screenshots({ entry }: { entry: Entry }) {
  const { locale: language, t: tr } = useI18n("ui");
  const files = localizedScreens(entry.screenshots, language);
  const shots = files.flatMap((file, i) => {
    const src = imageUrl(entry.id, file);
    if (!src) return [];
    const device = /-(desktop|phone)-/.exec(file)?.[1];
    return [
      {
        src,
        alt: device
          ? tr("{title} on {device}", {
              title: entry.title,
              device: tr(device),
            })
          : tr("{title} screenshot {index}", {
              title: entry.title,
              index: i + 1,
            }),
      },
    ];
  });
  return shots.length ? (
    <Gallery key={JSON.stringify(files)} shots={shots} />
  ) : null;
}

function Gallery({ shots }: { shots: Shot[] }) {
  const { t: tr } = useI18n("ui");
  const [index, show] = useState(0);
  const [open, setOpen] = useState(false);
  const [failed, fail] = useState<Set<number>>(new Set());
  const trigger = useRef<HTMLButtonElement>(null);
  const available = shots.flatMap((_, i) => (failed.has(i) ? [] : [i]));
  const move = (step: number) =>
    show(
      available[
        (available.indexOf(index) + step + available.length) % available.length
      ],
    );
  return (
    <section className="mb-6 min-w-0" aria-label={tr("Screenshots")}>
      <h2 className="ui-heading mb-3">{tr("Screenshots")}</h2>
      <div className="flex snap-x snap-proximity gap-3 overflow-x-auto overscroll-x-contain pb-1">
        {shots.map(({ src, alt }, i) =>
          failed.has(i) ? (
            <p
              key={src}
              className="grid h-44 w-52 max-w-[80%] shrink-0 place-content-center rounded-xl border border-border bg-muted/40 px-4 text-center text-xs text-muted-foreground sm:h-60"
            >
              {tr("Could not load")} {alt}
            </p>
          ) : (
            <Button
              key={src}
              type="button"
              variant="ghost"
              aria-label={`Enlarge ${alt}`}
              aria-expanded={open && i === index}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                show(i);
                setOpen(true);
              }}
              className="group relative grid h-44 max-w-[86%] shrink-0 cursor-zoom-in snap-start place-items-center overflow-hidden rounded-xl border border-border bg-muted/40 p-0 outline-none transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:h-60"
            >
              <img
                src={src}
                referrerPolicy="no-referrer"
                alt={alt}
                draggable={false}
                onError={() => fail((current) => new Set(current).add(i))}
                className="h-full max-h-44 max-w-full object-contain sm:max-h-60"
              />
              <span className="absolute right-2 bottom-2 rounded-full bg-background/90 p-2 text-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                <Icon glyph={zoomIn} size={16} />
              </span>
            </Button>
          ),
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          finalFocus={trigger}
          showCloseButton={false}
          className="w-max max-w-[calc(100%-1.5rem)] gap-0 overflow-hidden rounded-xl bg-card p-0 sm:max-w-[min(calc(100%-1.5rem),72rem)]"
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              move(event.key === "ArrowRight" ? 1 : -1);
            }
            event.stopPropagation();
          }}
        >
          <DialogTitle className="sr-only" aria-live="polite">
            {shots[index].alt}
          </DialogTitle>
          <Viewer
            key={index}
            shot={shots[index]}
            index={index}
            count={shots.length}
            move={available.length > 1 ? move : undefined}
            close={() => setOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </section>
  );
}

type Point = { x: number; y: number };
function Viewer({
  shot,
  index,
  count,
  move,
  close: exit,
}: {
  shot: Shot;
  index: number;
  count: number;
  move?: (step: number) => void;
  close: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const image = useRef<HTMLImageElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const start = useRef<Point | null>(null);
  const [zoom, set] = useState<Point & { width: number }>();
  const label = zoom ? "Fit image" : "Zoom in";
  function toggle(point: Point = { x: 0.5, y: 0.5 }) {
    if (zoom || !image.current) return set(undefined);
    const rect = image.current.getBoundingClientRect();
    set({
      ...point,
      width: Math.max(
        rect.width * 2,
        Math.min(image.current.naturalWidth, rect.width * 3),
      ),
    });
  }
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !zoom) return;
    box.scrollLeft = box.scrollWidth * zoom.x - box.clientWidth / 2;
    box.scrollTop = box.scrollHeight * zoom.y - box.clientHeight / 2;
  }, [zoom]);
  return (
    <>
      <div
        ref={viewport}
        className="max-h-[min(65dvh,calc(84dvh-5rem))] min-w-0 overflow-auto overscroll-contain"
      >
        <Button
          type="button"
          variant="ghost"
          aria-label={`${label} at point`}
          className={
            zoom
              ? "block h-auto w-max cursor-zoom-out p-0"
              : "block h-auto w-auto cursor-zoom-in touch-pan-y p-0"
          }
          onPointerDown={(e) => {
            if (!zoom) start.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerCancel={() => {
            start.current = null;
          }}
          onPointerUp={(event) => {
            const from = start.current;
            start.current = null;
            if (!from || !move) return;
            const delta = event.clientX - from.x;
            if (
              Math.abs(delta) > 48 &&
              Math.abs(delta) > 1.5 * Math.abs(event.clientY - from.y)
            )
              move(delta > 0 ? -1 : 1);
          }}
          onClick={(event) => {
            const rect = image.current?.getBoundingClientRect();
            if (!rect || event.detail === 0) return toggle();
            toggle({
              x: (event.clientX - rect.left) / rect.width,
              y: (event.clientY - rect.top) / rect.height,
            });
          }}
        >
          <img
            ref={image}
            referrerPolicy="no-referrer"
            alt={shot.alt}
            src={shot.src}
            draggable={false}
            className={
              zoom
                ? "block max-w-none"
                : "block max-h-[min(65dvh,calc(84dvh-5rem))] max-w-[min(calc(100dvw-1.5rem),72rem)] object-contain"
            }
            style={zoom ? { width: zoom.width } : undefined}
          />
        </Button>
      </div>
      <div className="flex items-center justify-center gap-1 p-2 text-muted-foreground">
        {move && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={tr("Previous screenshot")}
            onClick={() => move(-1)}
          >
            <Icon glyph={previous} />
          </Button>
        )}
        <span className="px-2 text-xs tabular-nums">
          {index + 1} / {count}
        </span>
        {move && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={tr("Next screenshot")}
            onClick={() => move(1)}
          >
            <Icon glyph={next} />
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          onClick={() => toggle()}
        >
          <Icon glyph={zoom ? zoomOut : zoomIn} />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={tr("Close preview")}
          onClick={exit}
        >
          <Icon glyph={close} />
        </Button>
      </div>
    </>
  );
}
