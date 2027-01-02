import { validPreference } from "@inf.codes/plugin-preferences/contract";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import { type Selection, Slot, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { RightPane } from "./panels";

const keys = {
  left: "inf.workbench.sidebar-width",
  right: "inf.workbench.right-width",
  bottom: "inf.workbench.panel-height",
};
type Side = keyof typeof keys;
const limit = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)));

function measure() {
  const root =
    typeof document === "undefined" ? undefined : document.documentElement;
  const viewport = typeof window === "undefined" ? 1120 : window.innerWidth;
  const mobile = root?.hasAttribute("data-mobile-app");
  const bar = root?.dataset.verticalBar;
  const read = (key: string) =>
    Number.parseFloat(root?.style.getPropertyValue(`--bar-${key}`) ?? "") || 0;
  const available = viewport - (bar ? read("inset") : viewport < 768 ? 0 : 64);
  const division = bar ? read("division") : 0;
  const gap = read("gap");
  const folded = division >= 224 && division + gap + 336 <= available;
  return {
    viewport,
    desktop: viewport >= 768 && !mobile && !bar,
    sheetWidth: Math.floor(viewport - (bar ? read("inset") : 0)),
    auto: mobile
      ? limit(available * 0.28, 228, 296)
      : limit(viewport * 0.225, 260, 344),
    max: limit(available - 340, 224, 480),
    fold: folded ? { division, gap } : null,
  };
}

export function usePanelSize(side: Side) {
  const key = keys[side];
  function parse(value: string | null) {
    // Height follows this display. Widths retain their existing synced limits.
    if (!value || value === "auto") return;
    if (
      side === "bottom"
        ? /^[1-9]\d{2,4}$/.test(value)
        : validPreference(key, value)
    )
      return Number(value);
  }
  const [custom, set] = useState(() => {
    try {
      return parse(localStorage.getItem(key));
    } catch {
      return undefined;
    }
  });
  const [preview, resize] = useState<number>();
  useLayoutEffect(() => onPreference(key, (value) => set(parse(value))), [key]);
  return {
    custom: preview ?? custom,
    resize,
    commit(value?: number) {
      resize(undefined);
      savePreference(key, value === undefined ? "auto" : String(value));
    },
  };
}

export function Divider({
  side,
  size,
  min,
  max,
  target,
}: {
  side: Side;
  size: number;
  min: number;
  max: number;
  target: ReturnType<typeof usePanelSize>;
}) {
  const { t: tr } = useI18n("ui");
  const drag = useRef<{
    pointer: number;
    start: number;
    size: number;
    next?: number;
  } | null>(null);
  const bottom = side === "bottom";
  const direction = side === "left" ? 1 : -1;
  const label = bottom
    ? tr("Resize bottom panel")
    : side === "right"
      ? tr("Resize right panel")
      : tr("Resize sidebar");
  const back = bottom ? "ArrowUp" : "ArrowLeft";
  const forward = bottom ? "ArrowDown" : "ArrowRight";
  return (
    <hr
      aria-label={label}
      aria-orientation={bottom ? "horizontal" : "vertical"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={`${size} px`}
      tabIndex={0}
      title={tr("Drag to resize · Double-click to reset")}
      className={side === "left" ? "sidebar-grip" : `${side}-panel-grip`}
      data-divider={side}
      onDoubleClick={() => target.commit()}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointer: event.pointerId,
          start: bottom ? event.clientY : event.clientX,
          size,
        };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (!from || event.pointerId !== from.pointer) return;
        const position = bottom ? event.clientY : event.clientX;
        from.next = limit(
          from.size + direction * (position - from.start),
          min,
          max,
        );
        target.resize(from.next);
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointer !== event.pointerId) return;
        const { next } = drag.current;
        drag.current = null;
        if (next !== undefined) target.commit(next);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current = null;
        target.resize(undefined);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") target.commit();
        else if (event.key === back)
          target.commit(limit(size - direction * 12, min, max));
        else if (event.key === forward)
          target.commit(limit(size + direction * 12, min, max));
        else if (event.key === "Home") target.commit(min);
        else if (event.key === "End") target.commit(max);
        else return;
        event.preventDefault();
      }}
    />
  );
}

export function usePanelWidth(hasPanel: boolean, frameWidth?: number) {
  const target = usePanelSize("left");
  const [
    { viewport, desktop, auto, max: listLimit, fold, sheetWidth },
    resize,
  ] = useState(measure);
  useLayoutEffect(() => {
    const update = () => resize(measure());
    window.addEventListener("resize", update);
    update();
    return () => window.removeEventListener("resize", update);
  }, []);
  const narrow = viewport < 768;
  const splitSpace = (frameWidth ?? sheetWidth) - (fold?.gap ?? 0);
  const drawer = narrow || (hasPanel && (!!fold || splitSpace < 224 + 700));
  const max =
    hasPanel && !drawer ? Math.min(listLimit, splitSpace - 700) : listLimit;
  const width = fold?.division ?? Math.min(target.custom ?? auto, max);
  const divider = fold ? null : (
    <Divider side="left" size={width} min={224} max={max} target={target} />
  );
  return {
    width,
    viewport,
    desktop,
    gap: fold?.gap ?? 0,
    divider,
    narrow,
    drawer,
    sheetWidth,
    splitSpace,
  };
}

export function RightPanel({
  context,
  available,
  sheetWidth,
  gap,
  division,
  viewport,
  right,
}: {
  context: Selection;
  available: number;
  sheetWidth: number;
  gap: number;
  division?: number;
  viewport?: number;
  right: RightPane;
}) {
  const target = usePanelSize("right");
  const panel = context.rightPanel;
  const split = panel?.active && !panel.compact;
  const min = 320;
  const max = split ? available - 340 : sheetWidth;
  const auto = split
    ? division
      ? available - division
      : Math.round(viewport ? viewport * 0.289 : available / 2)
    : sheetWidth < 640
      ? max
      : Math.min(Math.round(max * 0.9), 640);
  // Clamping and maximizing never overwrite the user's preferred size.
  const width =
    split && right.expanded
      ? available
      : limit(target.custom ?? auto, min, max);
  const divider = max > min && !(split && right.expanded) && (
    <Divider side="right" size={width} min={min} max={max} target={target} />
  );
  const sheet =
    panel?.compact && panel.active && max > 0
      ? { style: { width, maxWidth: "var(--sheet-limit)" }, divider }
      : undefined;
  const widget = right.widget;
  const body = widget && (
    <>
      {panel?.header?.(widget.closeLabel)}
      <div
        className="workspace-panel-content"
        data-panel-widget={widget.id}
        ref={right.setMount}
      />
    </>
  );
  return (
    <div
      className={split ? "workspace-right" : "contents"}
      style={split ? { width, marginInlineStart: gap } : undefined}
    >
      {split && divider}
      {widget &&
        (split ? (
          <aside
            aria-label={widget.name}
            className="relative flex min-h-0 flex-col"
          >
            {body}
          </aside>
        ) : (
          <Sheet
            open
            onOpenChange={(open) => {
              if (!open) right.show();
            }}
          >
            <SheetContent
              side="right"
              showCloseButton={false}
              style={sheet?.style}
              className="min-w-0 gap-0 bg-sidebar"
            >
              {sheet?.divider}
              <SheetTitle className="sr-only">{widget.name}</SheetTitle>
              {body}
            </SheetContent>
          </Sheet>
        ))}
      <Slot
        name="workbench.right/v1"
        context={
          sheet ? { ...context, rightPanel: { ...panel, sheet } } : context
        }
      />
    </div>
  );
}

export type Visit = { peer: string | null; id: string };
const same = (left: Visit | undefined, right: Visit) =>
  left?.peer === right.peer && left.id === right.id;

export function useHistory(
  peer: string | null,
  id: string | undefined,
  available: string[],
) {
  const [history, set] = useState<{ items: Visit[]; index: number }>({
    items: [],
    index: -1,
  });
  const valid = JSON.stringify(available);
  useEffect(() => {
    const ids = new Set<string>(JSON.parse(valid));
    set((previous) => {
      const items = previous.items.filter(
        (item) => item.peer !== peer || ids.has(item.id),
      );
      const last = previous.items[previous.index];
      const index = last ? items.indexOf(last) : -1;
      if (!id) return { items, index };
      const next = { peer, id };
      if (same(items[index], next)) return { items, index };
      const append = items.slice(0, index < 0 ? items.length : index + 1);
      append.push(next);
      return {
        items: append.slice(-100),
        index: Math.min(99, append.length - 1),
      };
    });
  }, [peer, id, valid]);
  function destination(offset: number) {
    const index = history.index + offset;
    const target = history.items[index];
    if (target) return { target, commit: () => set({ ...history, index }) };
  }
  return { back: destination(-1), forward: destination(1) };
}
