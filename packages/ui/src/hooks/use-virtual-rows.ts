"use client";

import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { RowLayout, type RowRange, rowSlice } from "../lib/virtual-rows";

export interface ReadingPosition {
  key?: string;
  offset?: number;
  following?: boolean;
}

interface Options {
  keys: readonly string[];
  viewport: RefObject<HTMLElement | null>;
  estimate: number;
  position?: ReadingPosition;
  follow?: boolean;
  pin?: string;
}

interface View extends RowRange {
  layout: RowLayout;
  height: number;
  active: number;
  overflow: boolean;
  following: boolean;
  retained: number[];
}

function initial(layout: RowLayout, position: ReadingPosition, height: number) {
  const index = layout.indices.get(position.key ?? "");
  const following = !!position.following;
  // A saved offset can be many screens into a reply that is currently
  // just an estimate. Mount that row so resize can apply the full offset.
  const top = following
    ? layout.offset(layout.keys.length) - height
    : index !== undefined
      ? Math.min(
          layout.offset(index) + (position.offset ?? 0),
          layout.offset(index + 1),
        )
      : 0;
  return {
    ...layout.window(top, height),
    layout,
    height,
    active: following ? layout.keys.length - 1 : (index ?? 0),
    overflow: false,
    following,
    retained: [],
  };
}

// scrollTop and ResizeObserver use layout pixels. Client rectangles include
// ancestor transforms, so a scaled menu would shift the window as it opens.
function layoutTop(node: HTMLElement) {
  let top = node.offsetTop;
  for (
    let parent = node.offsetParent;
    parent instanceof HTMLElement;
    parent = parent.offsetParent
  )
    top += parent.offsetTop + parent.clientTop;
  return top;
}

function rowOf(node: Node | null, root: HTMLElement) {
  const element = node instanceof Element ? node : node?.parentElement;
  const row = element?.closest<HTMLElement>("[data-virtual-row]");
  return row && root.contains(row) ? Number(row.dataset.virtualRow) : -1;
}

// A single reply can span many screens. After scrolling stops, remember a
// character near the top so rewrapping earlier lines in the *same* reply
// doesn't move the passage being read. Never touch the user's selection.
function readingLine(box: HTMLElement, list: HTMLElement) {
  const { top } = box.getBoundingClientRect();
  const { left, width } = list.getBoundingClientRect();
  const x = left + Math.min(width / 2, 24);
  const y = top + 12;
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret
    ? document.createRange()
    : document.caretRangeFromPoint?.(x, y);
  if (!range) return;
  if (caret) {
    range.setStart(caret.offsetNode, caret.offset);
    range.collapse(true);
  }
  const node = range.startContainer;
  if (!(node instanceof Text) || !list.contains(node)) return;
  const line = range.getBoundingClientRect();
  if (!line.height) return;
  const offset = line.top - top;
  return () => {
    if (!node.isConnected || range.startContainer !== node) return;
    const rect = range.getBoundingClientRect();
    if (rect.height)
      return (
        box.scrollTop + rect.top - box.getBoundingClientRect().top - offset
      );
  };
}

function retainRows(
  root: HTMLElement,
  range: RowRange,
  pin: number,
  interaction: number,
  release: () => void,
) {
  const keep = new Set<number>();
  function add(index: number) {
    if (index >= 0 && (index < range.first || index >= range.end))
      keep.add(index);
  }
  add(pin);
  add(interaction);
  add(rowOf(document.activeElement, root));
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed) {
    const start = rowOf(selection.anchorNode, root);
    const end = rowOf(selection.focusNode, root);
    if (start >= 0 || end >= 0)
      document.addEventListener("selectionchange", release);
    // Keep the entire native selection, including intermediate rows during a drag.
    if (start >= 0 && end >= 0)
      for (let i = Math.min(start, end); i <= Math.max(start, end); i++) add(i);
    else {
      add(start);
      add(end);
    }
  }
  return [...keep].sort((a, b) => a - b);
}

/**
 * Normal flow keeps selection, tab order, and dynamic content intact. A single
 * observer batches row changes. The scroll path never measures individual rows
 * and only publishes range, active rail entry and live edge changes.
 *
 * Attach root to the list inside the scrollport, with native anchoring disabled.
 * Give each row its logical key, data-virtual-row index, measure ref and the
 * returned before margin. Apply after as padding at the end of each slice.
 */
export function useVirtualRows({
  keys,
  viewport,
  estimate,
  position: saved,
  follow = false,
  pin,
}: Options) {
  const [local] = useState<ReadingPosition>(() => ({ following: follow }));
  const position = saved ?? local;
  const [sizes] = useState(() => new Map<string, number>());
  const layout = useMemo(
    () => new RowLayout(keys, sizes, estimate),
    [keys, sizes, estimate],
  );
  const [view, setView] = useState<View>(() => initial(layout, position, 640));
  const current =
    view.layout === layout ? view : initial(layout, position, view.height);
  const interaction = useRef<string | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const rows = useRef(new Set<HTMLElement>());
  // WebKit can clamp scrollTop between removing old rows and committing the
  // replacement spacers. Restore the position before the resulting scroll
  // event can be mistaken for a gesture.
  const beforeRemoval = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = viewport.current;
    const top = beforeRemoval.current;
    beforeRemoval.current = null;
    if (box && top !== null && box.scrollTop < top) box.scrollTop = top;
  });
  const observer = useRef<ResizeObserver | null>(null);
  const update = useRef<((index?: number) => void) | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  // Keep the trigger in place for one measurement. Two toggles before
  // ResizeObserver runs can cancel each other without causing a resize.
  const anchorToggle = useCallback((trigger: HTMLElement) => {
    anchor.current = anchor.current === trigger ? null : trigger;
  }, []);
  const measure = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      rows.current.add(node);
      observer.current?.observe(node);
      return () => {
        if (follow && beforeRemoval.current === null && viewport.current)
          beforeRemoval.current = viewport.current.scrollTop;
        rows.current.delete(node);
        observer.current?.unobserve(node);
      };
    },
    [follow, viewport],
  );
  const scrollTo = useCallback((index: number) => update.current?.(index), []);

  useLayoutEffect(() => {
    const box = viewport.current;
    const list = root.current;
    if (!box || !list) return;
    const length = keys.length;
    // Keep collapse/expand estimates, but release old chat keys after churn.
    if (sizes.size > length * 2 + 64) {
      for (const key of sizes.keys())
        if (!layout.indices.has(key)) sizes.delete(key);
    }
    const pinned = pin === undefined ? -1 : (layout.indices.get(pin) ?? -1);
    let previous: View | undefined;
    let inset = 0;
    let viewportHeight = 0;
    let height = 0;
    let width = 0;
    let extent = 0;
    let expected: number | undefined;
    let target: number | undefined;
    let input = false;
    let clipped = 0;
    let line: ReturnType<typeof readingLine>;
    let settle: number | undefined;
    const scrollEnd = "onscrollend" in box;
    // Keep an explicit trip to the end aligned as estimates settle, even for
    // menus. Only opt-in feeds keep following when the key list changes.
    let atEnd = false;

    function remember(top: number) {
      const index = layout.at(top - inset);
      position.key = keys[index];
      position.offset = top - inset - layout.offset(index);
    }

    function captureLine() {
      if (box && list && !position.following && !clipped)
        line = readingLine(box, list);
    }

    function retainedRows(range: RowRange) {
      return list
        ? retainRows(
            list,
            range,
            pinned,
            layout.indices.get(interaction.current ?? "") ?? -1,
            releaseSelection,
          )
        : [];
    }

    // A long drag can retain many rows. Release them when the selection
    // clears even if neither the scroll position nor any row size changes.
    function releaseSelection() {
      const selection = document.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        (list?.contains(selection.anchorNode) ||
          list?.contains(selection.focusNode))
      )
        return;
      document.removeEventListener("selectionchange", releaseSelection);
      if (!previous?.retained.length) return;
      const retained = retainedRows(previous);
      if (retained.length >= previous.retained.length) return;
      previous = { ...previous, retained };
      setView(previous);
    }

    function sync(top: number, scrolling = false) {
      if (!list || !height || !length) return;
      const relative = top - inset;
      remember(top);
      if (follow && (scrolling || !previous || target !== undefined)) {
        line = undefined;
        window.clearTimeout(settle);
        if (!position.following && (!scrollEnd || !previous))
          settle = window.setTimeout(captureLine, 80);
      }

      // Paint through the translucent composer. Keep navigation and scroll
      // anchors in the unobstructed part of the viewport.
      const range = layout.window(relative, viewportHeight, previous);
      const following = !!position.following;
      const active = !follow
        ? -1
        : following
          ? length - 1
          : top <= 1
            ? 0
            : layout.at(relative + height / 2);
      const overflow = extent > 1;
      if (
        previous &&
        range === previous &&
        previous.active === active &&
        previous.height === height &&
        previous.following === following &&
        previous.overflow === overflow
      )
        return;
      // A fling or scrollbar drag can cross the entire overscan in one
      // frame. Commit just these jumps before the browser paints the gap.
      const jump =
        scrolling &&
        previous &&
        range !== previous &&
        ((previous.first > 0 && relative < layout.offset(previous.first)) ||
          (previous.end < length &&
            relative + viewportHeight > layout.offset(previous.end)));
      const next = {
        layout,
        first: range.first,
        end: range.end,
        active,
        height,
        following,
        overflow,
        retained: retainedRows(range),
      };
      previous = next;
      if (jump) flushSync(() => setView(next));
      else setView(next);
    }

    // WebKit's rubber-band scroll can report negative positions and values
    // past the end. Neither is a real anchor for the next scroll or resize.
    function scrollPosition(raw: number, limit: number) {
      return Math.max(0, Math.min(raw, limit));
    }

    function moved(top: number, limit: number) {
      // Removing an estimate or closing an overlay can clamp scrollTop
      // before ResizeObserver delivers the new extent. That is not a gesture.
      if (
        expected === undefined ||
        Math.abs(top - Math.min(expected, limit)) <= 0.5 ||
        (position.following && !input && extent !== limit)
      )
        return false;
      input = false;
      clipped = 0;
      expected = top;
      target = undefined;
      atEnd = top > 0 && limit - top <= 0.5;
      position.following = follow && atEnd;
      return true;
    }

    function resize(entries?: ResizeObserverEntry[]) {
      if (!box || !list || !length || !box.clientHeight) return;
      const limit = Math.max(0, box.scrollHeight - box.clientHeight);
      const top = scrollPosition(box.scrollTop, limit);
      // The user can scroll after a render but before observer delivery.
      // Capture that intent against the old heights before replacing them.
      const scrolled = !!entries && moved(top, limit);
      if (scrolled) remember(top);
      input = false;
      let measuredTarget = false;
      function record(node: HTMLElement, size: number) {
        const index = Number(node.dataset.virtualRow);
        if (!keys[index]) return;
        if (index === target) measuredTarget = true;
        layout.measure(index, size);
        sizes.set(keys[index], size);
      }
      if (entries) {
        for (const entry of entries) {
          const node = entry.target as HTMLElement;
          if (rows.current.has(node))
            record(
              node,
              entry.borderBoxSize?.[0]?.blockSize ?? node.offsetHeight,
            );
        }
      } else {
        for (const node of rows.current) record(node, node.offsetHeight);
      }
      inset = layoutTop(list) - layoutTop(box) - box.clientTop;
      const previousHeight = height;
      viewportHeight = box.clientHeight;
      height = Math.max(
        1,
        viewportHeight -
          (Number.parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0),
      );
      // When a panel folds, or before the composer is first measured on
      // return, there may be too little content below the anchor. Keep
      // only the clipped distance for the reverse resize.
      // New output, a different row set or a gesture uses the visible
      // position, never that old target.
      if (height === previousHeight && limit > extent) clipped = 0;
      extent = limit;
      const index = target ?? layout.indices.get(position.key ?? "");
      let next = top;
      const trigger = anchor.current;
      anchor.current = null;
      if (trigger && list.contains(trigger)) {
        target = undefined;
        const start = layoutTop(trigger) - layoutTop(box) - box.clientTop;
        const style = getComputedStyle(trigger);
        const above = Number.parseFloat(style.scrollMarginTop) || 0;
        const below = Number.parseFloat(style.scrollMarginBottom) || 0;
        // A partly clipped header can grow to several lines when opened.
        // Respect its scroll margins, keeping the top visible if space is tight.
        next = Math.min(
          start - above,
          Math.max(top, start + trigger.offsetHeight + below - height),
        );
        atEnd = extent - Math.max(0, next) <= 2;
        position.following = follow && atEnd;
      } else if (position.following || atEnd) next = extent;
      else if (index !== undefined) {
        const offset =
          target === undefined
            ? (position.offset ?? 0) + clipped
            : Math.min(
                0,
                (layout.offset(index + 1) - layout.offset(index) - height) / 2,
              );
        next = inset + layout.offset(index) + offset;
        if (!scrolled && target === undefined && width !== box.clientWidth)
          next = line?.() ?? next;
      }
      width = box.clientWidth;
      clipped =
        follow && target === undefined && (clipped || height > previousHeight)
          ? Math.max(0, next - extent)
          : 0;
      expected = scrollPosition(next, extent);
      if (Math.abs(top - expected) > 0.5) box.scrollTop = expected;
      if (measuredTarget) target = undefined;
      sync(expected, scrolled);
    }

    function onScroll() {
      if (!box || !height || !length || expected === undefined) return;
      const raw = box.scrollTop;
      if (Math.abs(raw - expected) <= 0.5) return;
      const limit =
        raw < expected
          ? Math.max(0, box.scrollHeight - box.clientHeight)
          : extent;
      const top = scrollPosition(raw, limit);
      if (moved(top, limit)) sync(top, true);
    }

    function onInteraction(event: Event) {
      if (list) interaction.current = keys[rowOf(event.target as Node, list)];
    }

    function onInput() {
      input = true;
    }

    update.current = (index) => {
      if (index === undefined || index < 0 || index >= length) return;
      anchor.current = null;
      atEnd = index === length - 1;
      position.following = follow && atEnd;
      target = index;
      resize();
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    if (follow) box.addEventListener("scrollend", captureLine);
    box.addEventListener("wheel", onInput, { passive: true });
    box.addEventListener("touchmove", onInput, { passive: true });
    box.addEventListener("keydown", onInput);
    box.addEventListener("focusin", onInteraction, true);
    box.addEventListener("pointerdown", onInteraction, true);
    box.addEventListener("contextmenu", onInteraction, true);
    const watch = new ResizeObserver(resize);
    observer.current = watch;
    watch.observe(box);
    watch.observe(list);
    // Loading, retry and offline controls may change the inset above the rows.
    if (list.parentElement && list.parentElement !== box)
      watch.observe(list.parentElement);
    for (const node of rows.current) watch.observe(node);
    resize();
    return () => {
      watch.disconnect();
      window.clearTimeout(settle);
      box.removeEventListener("scrollend", captureLine);
      document.removeEventListener("selectionchange", releaseSelection);
      observer.current = null;
      update.current = null;
      box.removeEventListener("scroll", onScroll);
      box.removeEventListener("wheel", onInput);
      box.removeEventListener("touchmove", onInput);
      box.removeEventListener("keydown", onInput);
      box.removeEventListener("focusin", onInteraction, true);
      box.removeEventListener("pointerdown", onInteraction, true);
      box.removeEventListener("contextmenu", onInteraction, true);
    };
  }, [viewport, keys, layout, position, sizes, follow, pin]);

  // Preserve retained keys across prepends and reorders before React removes
  // their old DOM nodes. The next measurement checks focus and selection again.
  const retained =
    view.layout === layout
      ? current.retained
      : view.retained
          .flatMap((index) => {
            const next = layout.indices.get(view.layout.keys[index]);
            return next === undefined ? [] : [next];
          })
          .sort((a, b) => a - b);
  const pinned = pin === undefined ? undefined : layout.indices.get(pin);
  const keep =
    pinned !== undefined && !retained.includes(pinned)
      ? [...retained, pinned].sort((a, b) => a - b)
      : retained;
  return {
    root,
    measure,
    anchorToggle,
    scrollTo,
    active: current.active,
    following: current.following,
    overflow: current.overflow,
    height: current.height,
    slice: (from?: number, to?: number) =>
      rowSlice(layout, current, keep, from, to),
  };
}
