import type { Counts } from "./inspector";

export type Rect = { left: number; top: number; right: number; bottom: number };
export type Box = Rect & { name: string; instance: number; empty: boolean };

const startAttribute = "data-inf-slot-start";
const endAttribute = "data-inf-slot-end";
const selector = `template[${startAttribute}],template[${endAttribute}]`;

// Match only sibling boundaries, even for nested instances of the same slot.
// Ignore incomplete pairs while a host is moving or removing a subtree.
export function* pairs(markers: Iterable<Element>) {
  const stacks = new Map<Element, { start: Element; name: string }[]>();
  for (const marker of markers) {
    const parent = marker.parentElement;
    if (!parent) continue;
    const stack = stacks.get(parent) ?? [];
    const name = marker.getAttribute(startAttribute);
    if (name) {
      stack.push({ start: marker, name });
      stacks.set(parent, stack);
    } else {
      const current = stack.at(-1);
      if (current && current.name === marker.getAttribute(endAttribute)) {
        stack.pop();
        yield { ...current, end: marker, parent };
      }
    }
  }
}

function adjacent(marker: Element, forward: boolean) {
  let node = forward
    ? marker.nextElementSibling
    : marker.previousElementSibling;
  while (node) {
    if (node.tagName !== "TEMPLATE" && node.getClientRects().length)
      return node.getBoundingClientRect();
    node = forward ? node.nextElementSibling : node.previousElementSibling;
  }
}

// A collapsed range has no measurable box. Mark the insertion edge without
// inserting a measuring element into a flex row, a grid or a text node.
function insertion(
  start: Element,
  end: Element,
  parent: Element,
  style: CSSStyleDeclaration,
): Rect {
  const rect = parent.getBoundingClientRect();
  const next = adjacent(end, true);
  const previous = adjacent(start, false);
  const row =
    style.display.includes("flex") && style.flexDirection.startsWith("row");
  const reverse =
    style.flexDirection.endsWith("reverse") !==
    (row && style.direction === "rtl");
  const x = row
    ? reverse
      ? (next?.right ?? previous?.left ?? rect.right)
      : (next?.left ?? previous?.right ?? rect.left)
    : (rect.left + rect.right) / 2;
  const y = row
    ? (rect.top + rect.bottom) / 2
    : reverse
      ? (next?.bottom ?? previous?.top ?? rect.bottom)
      : (next?.top ?? previous?.bottom ?? rect.top);
  return { left: x - 4, top: y - 4, right: x + 4, bottom: y + 4 };
}

function clip(box: Rect, bounds: Rect) {
  const left = Math.max(box.left, bounds.left);
  const top = Math.max(box.top, bounds.top);
  const right = Math.min(box.right, bounds.right);
  const bottom = Math.min(box.bottom, bounds.bottom);
  if (right > left && bottom > top) return { left, top, right, bottom };
}

function rangeBounds(range: Range) {
  let box: Rect | undefined;
  for (const rect of range.getClientRects()) {
    if (rect.right <= rect.left || rect.bottom <= rect.top) continue;
    if (!box)
      box = {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      };
    else {
      box.left = Math.min(box.left, rect.left);
      box.top = Math.min(box.top, rect.top);
      box.right = Math.max(box.right, rect.right);
      box.bottom = Math.max(box.bottom, rect.bottom);
    }
  }
  return box;
}

export function measure(root: Document, viewport: Rect) {
  const mounts = new Map<string, Counts>();
  const boxes: Box[] = [];
  const observed = new Set<Element>();
  const range = root.createRange();
  const styles = new Map<Element, CSSStyleDeclaration>();
  function styleOf(element: Element) {
    let style = styles.get(element);
    if (!style) {
      style = (root.defaultView ?? window).getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  }
  // Many slots share a clipping ancestor. Read each ancestor's style once.
  const clips = new Map<Element, Rect | undefined>();
  function bounds(element: Element | null): Rect | undefined {
    if (!element) return viewport;
    if (clips.has(element)) return clips.get(element);
    const outer = bounds(element.parentElement);
    let result = outer;
    if (outer) {
      const style = styleOf(element);
      if (style.display === "none" || style.contentVisibility === "hidden")
        result = undefined;
      else if (
        style.display !== "contents" &&
        (style.overflowX !== "visible" || style.overflowY !== "visible")
      ) {
        const rect = element.getBoundingClientRect();
        // Keep the edge of a zero-sized empty container available as an anchor.
        result = clip(outer, {
          left: style.overflowX === "visible" ? outer.left : rect.left - 1,
          right: style.overflowX === "visible" ? outer.right : rect.right + 1,
          top: style.overflowY === "visible" ? outer.top : rect.top - 1,
          bottom:
            style.overflowY === "visible" ? outer.bottom : rect.bottom + 1,
        });
      }
    }
    clips.set(element, result);
    return result;
  }

  for (const { start, end, parent, name } of pairs(
    root.querySelectorAll(selector),
  )) {
    const count = mounts.get(name) ?? { mounted: 0, visible: 0, empty: 0 };
    count.mounted++;
    mounts.set(name, count);
    observed.add(parent);
    const visible = bounds(parent);
    if (!visible || styleOf(parent).visibility !== "visible") continue;
    let anchor = parent;
    while (anchor.parentElement && styleOf(anchor).display === "contents")
      anchor = anchor.parentElement;
    if (!anchor.getClientRects().length) continue;
    observed.add(anchor);
    // A view may resize inside a fixed-size parent, for example after an
    // image loads. Templates themselves never participate in layout.
    for (
      let node = start.nextElementSibling;
      node && node !== end;
      node = node.nextElementSibling
    ) {
      if (node.tagName !== "TEMPLATE") observed.add(node);
    }
    range.setStartAfter(start);
    range.setEndBefore(end);
    const content = rangeBounds(range);
    const box = clip(
      content ?? insertion(start, end, anchor, styleOf(anchor)),
      visible,
    );
    if (!box) continue;
    count.visible++;
    if (!content) count.empty++;
    boxes.push({ ...box, name, instance: count.mounted, empty: !content });
  }
  return { mounts, boxes, observed };
}

// Try the nearest free line above or below the slot. Keep the outlines
// independent, even when several empty extensions share an insertion point.
export function labels(boxes: readonly Box[], viewport: Rect, reserved: Rect) {
  const occupied = [reserved];
  const width = Math.max(1, viewport.right - viewport.left - 8);
  const last = Math.max(viewport.top, viewport.bottom - 20);
  return boxes.map((box) => {
    const labelWidth = Math.min(box.name.length * 6.7 + 12, width);
    const x = Math.max(
      viewport.left + 4,
      Math.min(box.left + 3, viewport.right - labelWidth - 4),
    );
    let y = Math.min(
      last,
      box.top >= viewport.top + 22 ? box.top - 20 : box.top + 3,
    );
    for (let step = 0; step <= (last - viewport.top) / 10; step++) {
      const line = y + (step % 2 ? -1 : 1) * Math.ceil(step / 2) * 21;
      if (line < viewport.top || line > last) continue;
      if (
        occupied.every(
          (other) =>
            other.left >= x + labelWidth + 2 ||
            other.right + 2 <= x ||
            other.top >= line + 20 ||
            other.bottom + 2 <= line,
        )
      ) {
        y = line;
        break;
      }
    }
    occupied.push({ left: x, right: x + labelWidth, top: y, bottom: y + 18 });
    return { ...box, x, y, labelWidth };
  });
}

export function observe(
  viewport: SVGSVGElement,
  toolbar: HTMLElement,
  onChange: (
    boxes: Box[],
    mounts: Map<string, Counts>,
    viewport: Rect,
    toolbar: Rect,
  ) => void,
) {
  const root = viewport.ownerDocument;
  const host = root.defaultView ?? window;
  let frame = 0;
  let observed = new Set<Element>();
  const resize = new host.ResizeObserver(schedule);
  resize.observe(viewport);
  resize.observe(toolbar);
  function schedule() {
    if (frame) return;
    frame = host.requestAnimationFrame(() => {
      frame = 0;
      const rect = viewport.getBoundingClientRect();
      const { mounts, boxes, observed: next } = measure(root, rect);
      for (const node of observed) if (!next.has(node)) resize.unobserve(node);
      for (const node of next) if (!observed.has(node)) resize.observe(node);
      observed = next;
      onChange(boxes, mounts, rect, toolbar.getBoundingClientRect());
    });
  }
  const mutations = new host.MutationObserver((changes) => {
    if (changes.some(({ target }) => !viewport.contains(target))) schedule();
  });
  mutations.observe(root.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: [
      startAttribute,
      endAttribute,
      "style",
      "class",
      "hidden",
      "open",
      "data-state",
      "data-edge",
      "aria-hidden",
    ],
  });
  const listeners = new AbortController();
  for (const event of ["resize", "scroll", "transitionend", "animationend"]) {
    host.addEventListener(event, schedule, {
      capture: true,
      signal: listeners.signal,
    });
  }
  schedule();
  return () => {
    listeners.abort();
    resize.disconnect();
    mutations.disconnect();
    host.cancelAnimationFrame(frame);
  };
}
