import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { ArrowDown, ArrowUp, Scan, X } from "@inf.codes/ui/components/icons";
import { useI18n } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Catalog } from "./catalog";
import { type Box, labels, observe, type Rect } from "./geometry";
import { type Inspector, useInspector } from "./inspector";

type Layout = { boxes: Box[]; viewport: Rect; toolbar: Rect };

function Highlights({ layout, focus }: { layout: Layout; focus?: string }) {
  const { boxes, viewport, toolbar } = layout;
  const items = labels(
    focus ? boxes.filter((box) => box.name === focus) : boxes,
    viewport,
    toolbar,
  );
  return (
    <g transform={`translate(${-viewport.left} ${-viewport.top})`}>
      {items.map(
        ({ name, instance, left, top, right, bottom, empty, x, y }) => (
          <g
            key={`${name}:${instance}`}
            fill="none"
            stroke={empty ? "#ad81ff" : "#10b8a4"}
            strokeWidth="1.5"
          >
            <rect
              x={left}
              y={top}
              width={Math.max(1, right - left)}
              height={Math.max(1, bottom - top)}
              rx="2"
              strokeDasharray={empty ? "3 2" : undefined}
            />
            <path d={`M${left} ${top}L${x + 4} ${y + 9}`} strokeWidth="1" />
          </g>
        ),
      )}
      {items.map(({ name, instance, x, y, labelWidth, empty }) => (
        <g
          key={`${name}:${instance}`}
          transform={`translate(${x} ${y})`}
          data-slot-highlight={name}
          data-empty={empty}
        >
          <rect
            width={labelWidth}
            height="18"
            rx="4"
            fill={empty ? "#594199" : "#065f56"}
          />
          <text
            x="6"
            y="12.5"
            fontSize="11"
            fill="white"
            textLength={Math.max(1, labelWidth - 12)}
            lengthAdjust="spacingAndGlyphs"
          >
            {name}
          </text>
        </g>
      ))}
    </g>
  );
}

export function Overlay({ inspector }: { inspector: Inspector }) {
  const { t: tr } = useI18n("ui");
  const { focus } = useInspector(inspector);
  const viewport = useRef<SVGSVGElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>();
  const [open, setOpen] = useState(false);
  const [bottom, setBottom] = useState(false);
  useLayoutEffect(() => {
    if (!viewport.current || !toolbar.current) return;
    return observe(
      viewport.current,
      toolbar.current,
      (boxes, mounts, viewport, toolbar) => {
        inspector.update(mounts);
        setLayout({ boxes, viewport, toolbar });
      },
    );
  }, [inspector]);
  const move = bottom ? "Move inspector to top" : "Move inspector to bottom";
  return createPortal(
    <>
      <div
        aria-hidden="true"
        className="slot-inspector-viewport pointer-events-none fixed z-[60] select-none"
      >
        <svg
          aria-hidden="true"
          ref={viewport}
          className="absolute inset-0 size-full font-mono"
          data-slot-highlights=""
        >
          {!open && layout && <Highlights layout={layout} focus={focus} />}
        </svg>
      </div>
      <div
        ref={toolbar}
        data-edge={bottom ? "bottom" : "top"}
        className="slot-inspector-bar fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border bg-popover p-1 text-popover-foreground shadow-floating"
      >
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-10 min-w-0 shrink px-2 md:h-8"
              />
            }
          >
            <Scan aria-hidden="true" />
            <span className="truncate">{tr("Slot catalog")}</span>
          </DialogTrigger>
          <DialogContent className="flex h-[min(42rem,calc(100dvh-2rem))] flex-col gap-3 overflow-hidden p-4 sm:max-w-xl sm:p-5">
            <DialogHeader className="gap-1 pr-7">
              <DialogTitle>{tr("Slot Inspector")}</DialogTitle>
              <DialogDescription>
                {tr(
                  "Use the scan button to isolate a visible slot. Purple marks an empty slot.",
                )}
              </DialogDescription>
            </DialogHeader>
            <Catalog inspector={inspector} onLocate={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
        {focus && (
          <Button
            type="button"
            size="sm"
            className="h-10 md:h-8"
            variant="secondary"
            title={focus}
            onClick={() => inspector.focus()}
          >
            {tr("Show all")}
          </Button>
        )}
        <Button
          type="button"
          className="size-10 md:size-8"
          size="icon"
          variant="ghost"
          title={move}
          aria-label={move}
          onClick={() => setBottom(!bottom)}
        >
          {bottom ? (
            <ArrowUp aria-hidden="true" />
          ) : (
            <ArrowDown aria-hidden="true" />
          )}
        </Button>
        <Button
          type="button"
          size="icon"
          className="size-10 md:size-8"
          variant="ghost"
          title={tr("Turn off slot highlights")}
          aria-label={tr("Turn off slot highlights")}
          onClick={() => inspector.enable(false)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    </>,
    document.body,
  );
}
