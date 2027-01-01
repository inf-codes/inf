import { validPreference } from "@inf.codes/plugin-preferences/contract";
import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import { type Selection, Slot, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const leftWidth = "inf.workbench.sidebar-width";
const rightWidth = "inf.workbench.right-width";
function measure() {
  const root =
    typeof document === "undefined" ? undefined : document.documentElement;
  const viewport = typeof window === "undefined" ? 1120 : window.innerWidth;
  const mobile = root?.hasAttribute("data-mobile-app");
  const bar = root?.dataset.verticalBar;
  const read = (key: string) =>
    Number.parseFloat(root?.style.getPropertyValue(`--bar-${key}`) ?? "") || 0;
  const available = viewport - (bar ? read("inset") : 56);
  const division = bar ? read("division") : 0;
  const gap = read("gap");
  const sheetGap = root
    ? Number.parseFloat(
        getComputedStyle(root).getPropertyValue("--sheet-gap"),
      ) || 0
    : 0;
  // Only align a real two-pane layout. Never squeeze chat into a sliver in
  // a narrow window while UIKit moves the app between displays.
  const folded = division >= 224 && division + gap + 336 <= available;
  const auto = mobile
    ? Math.max(228, Math.min(296, Math.round(available * 0.28)))
    : Math.max(264, Math.min(324, Math.round(viewport * 0.24)));
  const max = Math.min(480, Math.max(224, available - 354));
  return {
    viewport,
    sheetGap,
    sheetWidth: Math.floor(viewport - (bar ? read("inset") : 0)),
    auto,
    max,
    fold: folded ? { division, gap } : null,
  };
}

function useSavedWidth(key: string) {
  const parse = (value: string | null) =>
    value !== "auto" && validPreference(key, value) ? Number(value) : undefined;
  const [custom, set] = useState(() => {
    try {
      return parse(localStorage.getItem(key));
    } catch {
      return undefined;
    }
  });
  useLayoutEffect(() => onPreference(key, (value) => set(parse(value))), [key]);
  return custom;
}

function Divider({
  side,
  width,
  min,
  max,
}: {
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
}) {
  const { t: tr } = useI18n("ui");
  const drag = useRef<{ start: number; width: number } | null>(null);
  const direction = side === "right" ? -1 : 1;
  function change(value?: number) {
    savePreference(
      side === "right" ? rightWidth : leftWidth,
      value === undefined
        ? "auto"
        : String(Math.round(Math.min(Math.max(value, min), max))),
    );
  }
  return (
    <hr
      aria-label={
        side === "right" ? tr("Resize right panel") : tr("Resize sidebar")
      }
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} px`}
      tabIndex={0}
      title={tr("Drag to resize · Double-click to reset")}
      className={side === "right" ? "right-panel-grip" : "sidebar-grip"}
      onDoubleClick={() => change()}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (from && event.currentTarget.hasPointerCapture(event.pointerId))
          change(from.width + direction * (event.clientX - from.start));
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") change();
        else if (event.key === "ArrowLeft") change(width - direction * 12);
        else if (event.key === "ArrowRight") change(width + direction * 12);
        else if (event.key === "Home") change(min);
        else if (event.key === "End") change(max);
        else return;
        event.preventDefault();
      }}
    />
  );
}

export function usePanelWidth(hasPanel: boolean, frameWidth?: number) {
  const custom = useSavedWidth(leftWidth);
  const [
    { viewport, auto, max: listLimit, fold, sheetWidth, sheetGap },
    resize,
  ] = useState(measure);
  useLayoutEffect(() => {
    const update = () => resize(measure());
    window.addEventListener("resize", update);
    // The WebView can receive its initial UIKit geometry during React's mount.
    update();
    return () => window.removeEventListener("resize", update);
  }, []);
  const narrow = viewport < 768;
  const splitSpace = (frameWidth ?? sheetWidth) - (fold?.gap ?? 0);
  // Keep the chat and its tools side by side on tablets. Hide the pinned
  // list only when three columns cannot fit, or the fold separates two panes.
  const drawer = narrow || (hasPanel && (!!fold || splitSpace < 224 + 700));
  const max =
    hasPanel && !drawer ? Math.min(listLimit, splitSpace - 700) : listLimit;
  const width = fold?.division ?? Math.min(custom ?? auto, max);
  const divider = fold ? null : (
    <Divider side="left" width={width} min={224} max={max} />
  );
  return {
    width,
    gap: fold?.gap ?? 0,
    divider,
    narrow,
    drawer,
    sheetWidth: sheetWidth - 2 * sheetGap,
    splitSpace,
  };
}

export function RightPanel({
  context,
  available,
  sheetWidth,
  gap,
  division,
}: {
  context: Selection;
  available: number;
  sheetWidth: number;
  gap: number;
  division?: number;
}) {
  const custom = useSavedWidth(rightWidth);
  const panel = context.rightPanel;
  const split = panel?.active && !panel.compact;
  const min = 320;
  // A compact sheet is portalled to the viewport. The split pane must leave
  // room for the chat and never include the chat list or the display fold.
  const max = split ? available - 340 : sheetWidth;
  const auto = split
    ? division
      ? available - division
      : Math.round(available / 2)
    : sheetWidth < 640
      ? max
      : Math.min(Math.round(max * 0.9), 640);
  // Clamping for a smaller window must never overwrite the preferred width.
  const width = Math.min(max, Math.max(min, custom ?? auto));
  const divider = max > min && (
    <Divider side="right" width={width} min={min} max={max} />
  );
  const sheet =
    panel?.compact && panel.active && max > 0
      ? {
          style: { width, maxWidth: "var(--sheet-limit)" },
          divider,
        }
      : undefined;
  return (
    <div
      className={split ? "workspace-right" : "contents"}
      style={split ? { width, marginInlineStart: gap } : undefined}
    >
      {split && divider}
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
