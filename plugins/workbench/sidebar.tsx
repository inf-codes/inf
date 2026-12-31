import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const storage = "inf.workbench.sidebar-width";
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
  // Only align a real two-pane layout. Never squeeze chat into a sliver in
  // a narrow window while UIKit moves the app between displays.
  const folded = division >= 224 && division + gap + 336 <= available;
  const auto = mobile
    ? Math.max(228, Math.min(296, Math.round(available * 0.28)))
    : Math.max(264, Math.min(324, Math.round(viewport * 0.24)));
  const max = Math.min(480, Math.max(224, available - 354));
  return { viewport, auto, max, fold: folded ? { division, gap } : null };
}

function saved(raw?: string) {
  try {
    const value = Number(raw ?? localStorage.getItem(storage));
    if (value >= 224 && value <= 480) return value;
  } catch {
    // Server rendering and private WebViews may not have local storage.
  }
}

export function usePanelWidth() {
  const [custom, set] = useState(saved);
  useLayoutEffect(
    () => onPreference(storage, (value) => set(saved(value))),
    [],
  );
  const [{ viewport, auto, max, fold }, resize] = useState(measure);
  const drag = useRef<{ start: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const update = () => resize(measure());
    window.addEventListener("resize", update);
    // The WebView can receive its initial UIKit geometry during React's mount.
    update();
    return () => window.removeEventListener("resize", update);
  }, []);
  const width = fold?.division ?? Math.min(custom ?? auto, max);
  function change(value?: number) {
    const next =
      value === undefined
        ? undefined
        : Math.round(Math.min(Math.max(value, 224), max));
    savePreference(storage, next ? String(next) : "auto");
  }
  const divider = fold ? null : (
    <hr
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={224}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      className="sidebar-grip"
      onDoubleClick={() => change()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (from && event.currentTarget.hasPointerCapture(event.pointerId))
          change(from.width + event.clientX - from.start);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") change();
        else if (event.key === "ArrowLeft") change(width - 12);
        else if (event.key === "ArrowRight") change(width + 12);
        else return;
        event.preventDefault();
      }}
    />
  );
  return { width, gap: fold?.gap ?? 0, divider, narrow: viewport < 768 };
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
