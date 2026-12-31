import { useEffect, useRef, useState } from "react";

const storage = "inf.workbench.sidebar-width";
const bounds = (width: number) =>
  Math.round(Math.min(Math.max(width, 224), 480, window.innerWidth - 410));

function saved() {
  try {
    const value = Number(localStorage.getItem(storage));
    if (value >= 224 && value <= 480) return value;
  } catch {
    // Server rendering and private WebViews may not have local storage.
  }
}

export function usePanelWidth() {
  const [custom, set] = useState(saved);
  const [viewport, resize] = useState(
    typeof window === "undefined" ? 1120 : window.innerWidth,
  );
  const drag = useRef<{ start: number; width: number } | null>(null);
  useEffect(() => {
    const update = () => resize(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const width = Math.min(
    custom ?? Math.max(264, Math.min(324, Math.round(viewport * 0.24))),
    Math.max(224, viewport - 410),
  );
  function change(value?: number) {
    const next = value === undefined ? undefined : bounds(value);
    set(next);
    try {
      localStorage.setItem(storage, next ? String(next) : "auto");
    } catch {
      /* The width still applies to the current session. */
    }
  }
  const divider = (
    <hr
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={224}
      aria-valuemax={Math.min(480, viewport - 410)}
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
  return { width, divider, narrow: viewport < 768 };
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
