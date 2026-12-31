import { expect, test } from "bun:test";
import { labels, measure, observe, pairs, type Rect } from "../geometry";

const viewport = { left: 0, top: 0, right: 320, bottom: 568 };
function element(rect: Rect, style = {}, parentElement: Element | null = null) {
  return {
    parentElement,
    style: {
      display: "block",
      visibility: "visible",
      overflowX: "visible",
      overflowY: "visible",
      flexDirection: "row",
      ...style,
    },
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
  } as unknown as Element;
}

function markers(parent: Element, name = "other.slot/v2", rects: Rect[] = []) {
  const marker = (side: string) => ({
    parentElement: parent,
    tagName: "TEMPLATE",
    getAttribute: (attr: string) =>
      attr === `data-inf-slot-${side}` ? name : null,
  });
  const end = marker("end");
  const start = { ...marker("start"), end, rects };
  return [start, end] as unknown as [Element, Element];
}

// A Range fixture asserts that the measured interval excludes both templates.
// Each start records the exact end it may be paired with and its text/element rects.
function documentWith(...nodes: Element[]) {
  let selected: { end: Element; rects: Rect[] };
  return {
    defaultView: { getComputedStyle: (node: HTMLElement) => node.style },
    querySelectorAll: (selector: string) => {
      expect(selector).toContain("template[data-inf-slot-start]");
      expect(selector).toContain("template[data-inf-slot-end]");
      return nodes;
    },
    createRange: () => ({
      setStartAfter(start: typeof selected) {
        selected = start;
      },
      setEndBefore(end: Element) {
        expect(end).toBe(selected.end);
      },
      getClientRects() {
        return selected.rects;
      },
    }),
  } as unknown as Document;
}

test("live measurements batch changes, ignore the SVG and stop without leaving observers or a pending frame", () => {
  const parent = element(viewport);
  const root = documentWith(...markers(parent));
  const svg = Object.assign(element(viewport), {
    ownerDocument: root,
    contains: (node: Element) => node === svg,
  }) as SVGSVGElement;
  const toolbar = element(viewport) as HTMLElement;
  const events = new EventTarget();
  const watched = new Set<Element>();
  const frames: FrameRequestCallback[] = [];
  let mutation!: (changes: { target: Element }[]) => void;
  let watching = false;
  Object.assign(root.defaultView as Window, {
    addEventListener: events.addEventListener.bind(events),
    requestAnimationFrame(callback: FrameRequestCallback) {
      return frames.push(callback);
    },
    cancelAnimationFrame(id: number) {
      frames.splice(id - 1, 1);
    },
    ResizeObserver: class {
      observe(node: Element) {
        watched.add(node);
      }
      disconnect() {
        watched.clear();
      }
    },
    MutationObserver: class {
      constructor(callback: typeof mutation) {
        mutation = callback;
      }
      observe() {
        watching = true;
      }
      disconnect() {
        watching = false;
      }
    },
  });
  let measurements = 0;
  const stop = observe(svg, toolbar, (boxes) => {
    expect(boxes).toHaveLength(1);
    measurements++;
  });
  events.dispatchEvent(new Event("resize"));
  events.dispatchEvent(new Event("scroll"));
  expect(frames).toHaveLength(1);
  frames.shift()?.(0);
  expect(watching).toBe(true);
  expect(watched).toEqual(new Set([svg, toolbar, parent]));
  mutation([{ target: svg }]);
  expect(frames).toHaveLength(0);
  mutation([{ target: parent }]);
  expect(frames).toHaveLength(1);
  frames.shift()?.(1);
  events.dispatchEvent(new Event("scroll"));
  expect(frames).toHaveLength(1);
  stop();
  expect(frames).toHaveLength(0);
  expect(watching).toBe(false);
  expect(watched.size).toBe(0);
  events.dispatchEvent(new Event("resize"));
  expect(frames).toHaveLength(0);
  expect(measurements).toBe(2);
});

test("pairs are scoped to sibling boundaries, including same-name nesting and missing ends", () => {
  const one = element(viewport);
  const two = element(viewport);
  const [outside, last] = markers(one);
  const [inside, innerEnd] = markers(one);
  const [missing, wrong] = markers(two);
  const result = [...pairs([outside, inside, wrong, innerEnd, missing, last])];
  expect(result).toHaveLength(2);
  expect(result[0].start).toBe(inside);
  expect(result[0].end).toBe(innerEnd);
  expect(result[1].start).toBe(outside);
  expect(result[1].end).toBe(last);
});

test("repeated third-party slots merge multiple text and element rects per instance, clipping to the viewport", () => {
  const parent = element(viewport);
  const name = "third.party/v3";
  const first = markers(parent, name, [
    { left: -4, top: 4, right: 72, bottom: 21 },
    { left: 8, top: 19, right: 145, bottom: 93 },
    { left: 0, top: 0, right: 0, bottom: 0 },
  ]);
  const second = markers(parent, name, [
    { left: 5, top: 110, right: 360, bottom: 120 },
  ]);
  const { mounts, boxes } = measure(
    documentWith(...first, ...second),
    viewport,
  );
  expect(mounts.get(name)).toEqual({ mounted: 2, visible: 2, empty: 0 });
  expect(boxes).toEqual([
    {
      name,
      instance: 1,
      left: 0,
      top: 4,
      right: 145,
      bottom: 93,
      empty: false,
    },
    {
      name,
      instance: 2,
      left: 5,
      top: 110,
      right: 320,
      bottom: 120,
      empty: false,
    },
  ]);
});

test("empty slots mark a sibling edge or the closest box through display: contents", () => {
  const rect = { left: 10, top: 30, right: 210, bottom: 80 };
  const flex = element(rect, { display: "flex" });
  const [start, end] = markers(flex);
  Object.assign(end, { nextElementSibling: element({ ...rect, left: 133 }) });
  const contents = element(rect, { display: "contents" }, element(rect));
  const result = measure(
    documentWith(start, end, ...markers(contents)),
    viewport,
  );
  expect(result.boxes[0]).toMatchObject({
    left: 129,
    top: 51,
    right: 137,
    bottom: 59,
    empty: true,
  });
  expect(result.boxes[1]).toMatchObject({
    left: 106,
    top: 26,
    right: 114,
    bottom: 34,
    empty: true,
  });
  expect(result.mounts.get("other.slot/v2")).toEqual({
    mounted: 2,
    visible: 2,
    empty: 2,
  });
});

test("hidden routes and scrolled out slots remain mounted without phantom highlights", () => {
  const parent = element(viewport);
  const hidden = element(viewport, { display: "none" });
  const clipped = element({ ...viewport, bottom: 50 }, { overflowY: "auto" });
  const name = "chat.repeated/v1";
  const result = measure(
    documentWith(
      ...markers(element(viewport, {}, hidden), name),
      ...markers(element(viewport, { visibility: "hidden" }), name),
      ...markers(parent, name, [{ ...viewport, top: 600, bottom: 780 }]),
      ...markers(clipped, name, [{ ...viewport, top: 80 }]),
    ),
    viewport,
  );
  expect(result.boxes).toEqual([]);
  expect(result.mounts.get(name)).toEqual({ mounted: 4, visible: 0, empty: 0 });
});

test("mobile labels fit the safe area and avoid the toolbar and each other", () => {
  const safe = { left: 4, right: 316, top: 31, bottom: 544 };
  const reserved = { ...safe, bottom: 85 };
  const items = labels(
    Array.from({ length: 6 }, (_, i) => ({
      name: `custom.${"long".repeat(12)}/v1`,
      empty: true,
      instance: i + 1,
      top: safe.top,
      left: 300,
      bottom: 40,
      right: 310,
    })),
    safe,
    reserved,
  );
  expect(items).toHaveLength(6);
  for (const { x, y, labelWidth } of items) {
    expect(x).toBeGreaterThanOrEqual(safe.left);
    expect(x + labelWidth).toBeLessThanOrEqual(safe.right);
    expect(y).toBeGreaterThan(reserved.bottom);
    expect(y + 18).toBeLessThanOrEqual(safe.bottom);
    expect(items.filter((item) => Math.abs(item.y - y) < 20)).toHaveLength(1);
  }
});
