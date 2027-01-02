import {
  type KeyboardEvent,
  type PointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Bounds = { left: number; top: number; right: number; bottom: number };
export const edges = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Edge = (typeof edges)[number];
const key = "inf.dots.panelSize.v1";
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(n, max));

function readSize(): Size | undefined {
  try {
    const size = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      Number.isSafeInteger(size?.width) &&
      Number.isSafeInteger(size?.height) &&
      size.width > 0 &&
      size.height > 0
    )
      return size;
  } catch {}
}

// Resizing one edge leaves the opposite edge fixed, even at the limits.
export function resize(
  start: Bounds,
  edge: Edge,
  dx: number,
  dy: number,
  area: Bounds,
) {
  // DOMRect exposes edges through prototype getters, not enumerable fields.
  const box = {
    left: start.left,
    top: start.top,
    right: start.right,
    bottom: start.bottom,
  };
  if (edge.includes("w"))
    box.left = clamp(start.left + dx, area.left, start.right - 280);
  if (edge.includes("n"))
    box.top = clamp(start.top + dy, area.top, start.bottom - 260);
  if (edge.includes("e"))
    box.right = clamp(
      start.right + dx,
      Math.min(start.left + 280, area.right),
      area.right,
    );
  if (edge.includes("s"))
    box.bottom = clamp(
      start.bottom + dy,
      Math.min(start.top + 260, area.bottom),
      area.bottom,
    );
  return box;
}

function available(node: HTMLElement) {
  const v = window.visualViewport;
  const w = v?.width ?? window.innerWidth;
  const h = v?.height ?? window.innerHeight;
  const x = v?.offsetLeft ?? 0;
  const y = v?.offsetTop ?? 0;
  const small = w <= 680;
  const gap = small ? 10 : 20;
  const safe = getComputedStyle(node);
  const inset = (side: string) =>
    gap + (parseFloat(safe.getPropertyValue(`--dots-${side}`)) || 0);
  return {
    left: x + inset("left"),
    top: y + inset("top"),
    right: x + w - inset("right"),
    bottom: y + h - inset("bottom"),
    small,
  };
}

type Drag = { id: number; start: Point; box: DOMRect; edge?: Edge };
type Layout = { left: number; top: number; width?: number; height?: number };

// Keep the avatar and panel anchored together. A temporary resize (keyboard,
// rotation, smaller window) must never overwrite the user's preferred size.
export function usePosition(open: boolean, chatKey?: string) {
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<Point | undefined>(undefined);
  const [initial] = useState(readSize);
  const preferred = useRef(initial);
  const drag = useRef<Drag | undefined>(undefined);
  const moving = useRef(false);
  const [style, position] = useState<Layout>();
  const adjust = useRef<(dx: number, dy: number) => void>(() => {});
  function remember() {
    try {
      localStorage.setItem(key, JSON.stringify(preferred.current ?? null));
    } catch {}
  }
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const viewport = window.visualViewport;
    // The composer can grow with the draft, attachments and chat actions.
    // Follow it only while the launcher is still in its default position.
    const composer =
      !open && chatKey
        ? document.querySelector<HTMLElement>("[data-chat-composer]")
        : null;
    const field = composer?.querySelector<HTMLElement>("[data-chat-field]");
    function fit() {
      if (!node) return;
      const { left, top, right, bottom, small } = available(node);
      const point = anchor.current;
      const width = open
        ? Math.min(Math.max(preferred.current?.width ?? 384, 280), right - left)
        : node.offsetWidth;
      const height = open
        ? Math.min(
            Math.max(preferred.current?.height ?? (small ? 590 : 540), 260),
            bottom - top,
          )
        : node.offsetHeight;
      let base = point?.y ?? bottom - (open ? 0 : small ? 118 : 112);
      if (!point && composer && field) {
        const area = composer.getBoundingClientRect();
        const column = field.getBoundingClientRect();
        const gap = 12;
        if (
          column.width &&
          column.right + gap > right - width &&
          area.top - gap < base &&
          area.bottom + gap > base - height
        )
          base = area.top - gap;
      }
      const pos: Layout = {
        left: Math.round(
          clamp((point?.x ?? right) - width, left, right - width),
        ),
        top: Math.round(clamp(base - height, top, bottom - height)),
        ...(open && { width, height }),
      };
      position((prev) =>
        prev?.left === pos.left &&
        prev.top === pos.top &&
        prev.width === pos.width &&
        prev.height === pos.height
          ? prev
          : pos,
      );
    }
    function scale(rect: DOMRect, edge: Edge, dx: number, dy: number) {
      if (!node) return;
      const { left, right, top, bottom } = resize(
        rect,
        edge,
        dx,
        dy,
        available(node),
      );
      preferred.current = {
        width: Math.round(right - left),
        height: Math.round(bottom - top),
      };
      anchor.current = { x: right, y: bottom };
      fit();
    }
    adjust.current = (dx, dy) => {
      if (dx || dy) scale(node.getBoundingClientRect(), "nw", dx, dy);
      else {
        preferred.current = undefined;
        fit();
      }
      remember();
    };
    function move(e: globalThis.PointerEvent) {
      const item = drag.current;
      if (!item || e.pointerId !== item.id) return;
      const dx = e.clientX - item.start.x,
        dy = e.clientY - item.start.y;
      if (!moving.current && Math.hypot(dx, dy) < (item.edge ? 1 : 5)) return;
      moving.current = true;
      if (item.edge) return scale(item.box, item.edge, dx, dy);
      anchor.current = { x: item.box.right + dx, y: item.box.bottom + dy };
      fit();
    }
    function up(e?: globalThis.PointerEvent) {
      if (!drag.current || (e && drag.current.id !== e.pointerId)) return;
      if (drag.current.edge && moving.current) remember();
      drag.current = undefined;
    }
    const blur = () => up();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    if (composer) {
      observer.observe(composer);
      if (composer.parentElement) observer.observe(composer.parentElement);
    }
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    window.addEventListener("resize", fit);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", blur);
    return () => {
      up();
      observer.disconnect();
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", blur);
    };
  }, [open, chatKey]);
  function grab(e: PointerEvent<HTMLElement>, edge?: Edge) {
    const bounds = box.current?.getBoundingClientRect();
    if (!bounds || !e.isPrimary || e.button !== 0 || drag.current) return;
    if (edge) e.preventDefault();
    moving.current = false;
    drag.current = {
      id: e.pointerId,
      start: { x: e.clientX, y: e.clientY },
      box: bounds,
      edge,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function keyboard(e: KeyboardEvent) {
    const step = e.shiftKey ? 48 : 12;
    const dx =
      e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    e.stopPropagation();
    adjust.current(dx, dy);
  }
  return {
    box,
    style,
    grab,
    moved: () => moving.current,
    keyboard,
    reset: () => adjust.current(0, 0),
  };
}
