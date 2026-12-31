"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type MouseEvent,
  memo,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "../../../lib/utils";
import { EASE_OUT, SPRING_LAYOUT } from "../../lib/ease";
import { useDismiss } from "../../lib/hooks/use-dismiss";
import { useHoverGesture } from "../../lib/hooks/use-hover-gesture";
import { useTapGesture } from "../../lib/hooks/use-tap-gesture";
import { useMessages } from "../../lib/i18n";

/** English defaults. Override per instance with `labels`, or app-wide with `LocaleProvider`. */
export const previewRailMessages = {
  label: "Section navigation",
};

export type PreviewRailMessages = typeof previewRailMessages;

export interface PreviewRailItem {
  /** Unique key, used for the active item and passed to `onActiveChange`. */
  id: string;
  /** Title of the preview card and the tick's accessible name. */
  label: string;
  /** Accessible name for the tick when it should differ from `label`. */
  ariaLabel?: string;
  /** Muted text under the title in the preview card. */
  description?: ReactNode;
  /** Makes the tick a link; on touch, the first tap shows the preview. */
  href?: string;
  /** Link target for `href`. */
  target?: "_blank" | "_self" | "_parent" | "_top";
  /** Link `rel`. Default: "noreferrer noopener" when `target` is "_blank" */
  rel?: string;
}

export interface PreviewRailProps {
  /** Rail entries, each a tick with a preview card and an optional link. */
  items: PreviewRailItem[];
  /** Accessible name for the rail's nav element. Default: "Section navigation" */
  label?: string;
  /** Lay the ticks out in a column or a row. Default: "vertical" */
  orientation?: "vertical" | "horizontal";
  /** The selected item id, for controlled use. */
  activeId?: string;
  /** The initial selected item id when uncontrolled. Default: the first item. */
  defaultActiveId?: string;
  /** Called with the item id when an item is selected. */
  onActiveChange?: (id: string) => void;
  /** Called with the item when it is clicked or tapped. */
  onItemSelect?: (item: PreviewRailItem) => void;
  /** A long vertical rail can scroll independently of its transcript. */
  windowed?: { active: number; height: number; scrollTo(index: number): void };
  /** Custom content for the hover card. Default: the item's label and description. */
  renderPreview?: (item: PreviewRailItem) => ReactNode;
  /** Show a preview card beside the hovered or focused tick. Default: true */
  showPreview?: boolean;
  /** Which side of the rail the vertical preview card sits on. Default: "after" */
  previewSide?: "before" | "after";
  /** Keep the selected tick lit independently of the preview. Default: false */
  highlightActive?: boolean;
  /** Length of each tick's slot along the rail (px). Default: 24 */
  itemSize?: number;
  children?: ReactNode;
  /** Classes merged onto the root element. */
  className?: string;
  /** Classes merged onto the nav element that holds the ticks. */
  railClassName?: string;
  /** Classes merged onto the layer that positions the preview cards. */
  previewContainerClassName?: string;
  /** Classes merged onto the wrapper around the shown preview card. */
  previewClassName?: string;
  /** Override any built-in string. */
  labels?: Partial<PreviewRailMessages>;
}

// A change of active message only affects that tick and its two neighbors.
const RailTick = memo(function RailTick({
  horizontal,
  scale,
}: {
  horizontal: boolean;
  scale: number;
}) {
  return (
    <span
      data-slot="preview-rail-tick"
      aria-hidden="true"
      style={{
        transform: horizontal ? `scaleY(${scale})` : `scaleX(${scale})`,
      }}
      className={cn(
        "block bg-current motion-safe:transition-transform motion-safe:duration-100 motion-safe:ease-out",
        horizontal ? "h-12 w-0.5 origin-bottom" : "h-0.5 w-12 origin-left",
        scale === 1 && "text-foreground",
      )}
    />
  );
});

export function PreviewRailCard({
  item,
}: {
  item: Pick<PreviewRailItem, "label" | "description">;
}) {
  return (
    <div
      data-slot="preview-rail-card"
      className="rounded-2xl border border-border bg-card p-4 shadow-sm"
    >
      <p
        data-slot="preview-rail-title"
        className="font-medium text-card-foreground"
      >
        {item.label}
      </p>
      {item.description ? (
        <div
          data-slot="preview-rail-description"
          className="mt-1 text-sm leading-6 text-muted-foreground"
        >
          {item.description}
        </div>
      ) : null}
    </div>
  );
}

export function PreviewRail({
  items,
  label: labelProp,
  orientation = "vertical",
  activeId,
  defaultActiveId,
  onActiveChange,
  onItemSelect,
  renderPreview,
  showPreview = true,
  previewSide = "after",
  highlightActive = false,
  itemSize = 24,
  windowed,
  children,
  className,
  railClassName,
  previewContainerClassName,
  previewClassName,
  labels,
}: PreviewRailProps) {
  const t = useMessages("previewRail", previewRailMessages, labels);
  const label = labelProp ?? t("label");
  const uid = useId();
  const reduce = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const [internalActiveId, setInternalActiveId] = useState(
    defaultActiveId ?? items[0]?.id ?? "",
  );
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  // A finger cannot hover, so a tap lights the tick instead. Kept apart from
  // the hovered one: they end in different ways, and a stray mouse move must
  // not clear a tick the keyboard or a tap chose.
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // A click carries no pointerType, so the pointerdown before it is what says
  // whether the activation was a tap. Keyboard activation has none at all.
  const tap = useTapGesture<boolean>();
  const hover = useHoverGesture();

  const clearPinned = useCallback(() => setPinnedId(null), []);

  // The next tap outside the rail stands in for the pointer leaving it. The
  // card is a preview, so that tap passes through to whatever it landed on.
  useDismiss(pinnedId !== null, clearPinned, rootRef);

  const requestedActiveId = activeId ?? internalActiveId;
  const selectedId = windowed
    ? requestedActiveId
    : items.some((item) => item.id === requestedActiveId)
      ? requestedActiveId
      : (items[0]?.id ?? "");
  const nav = useRef<HTMLElement>(null);
  const [offset, setOffset] = useState(0);
  const focus = useRef<number | null>(null);
  const capacity = windowed
    ? Math.max(1, Math.floor((windowed.height - 32) / itemSize))
    : items.length;
  const scrollable = capacity < items.length;
  const first = scrollable
    ? Math.max(
        0,
        Math.min(items.length - capacity, Math.floor(offset / itemSize)) - 4,
      )
    : 0;
  const visible = scrollable ? items.slice(first, first + capacity + 9) : items;
  const active = windowed?.active;
  const focused = useMemo(
    () =>
      scrollable && focusedId
        ? items.findIndex((item) => item.id === focusedId)
        : -1,
    [scrollable, focusedId, items],
  );
  // Retain a keyboard-focused button even when the transcript scrolls
  // independently. Exactly one stop keeps Tab from traversing a long rail.
  const inside = (index: number) =>
    index >= first && index < first + visible.length;
  const ticks =
    focused >= 0 && !inside(focused) ? [...visible, items[focused]] : visible;
  const tabStop =
    focused >= 0
      ? focused
      : active !== undefined && inside(active)
        ? active
        : first + Math.min(4, visible.length - 1);
  useLayoutEffect(() => {
    const node = nav.current;
    if (!node || !scrollable || active === undefined) return;
    const top = active * itemSize;
    if (
      top < node.scrollTop ||
      top + itemSize > node.scrollTop + node.clientHeight - 8
    ) {
      node.scrollTop = top - (node.clientHeight - itemSize) / 2;
      setOffset(node.scrollTop);
    }
  }, [active, itemSize, scrollable, capacity]);
  useLayoutEffect(() => {
    if (focus.current === null) return;
    const button = nav.current?.querySelector<HTMLElement>(
      `[data-rail-index="${focus.current}"]`,
    );
    if (button) {
      button.focus({ preventScroll: true });
      focus.current = null;
    }
  });
  const displayedId = hoveredId ?? pinnedId ?? focusedId ?? "";
  const displayedIndex = visible.findIndex((item) => item.id === displayedId);
  // The transcript can scroll while a stationary pointer, keyboard focus
  // or touch preview stays on another message. Keep the current tick longest.
  const highlightedId = highlightActive ? selectedId : displayedId;
  const highlightedIndex = highlightActive
    ? visible.findIndex((item) => item.id === selectedId)
    : displayedIndex;
  const previews = windowed
    ? displayedId && displayedIndex >= 0
      ? [visible[displayedIndex]]
      : []
    : visible;
  // A windowed rail renders just the open card. Position its center at the
  // tick, clamped to the space between the header and the floating composer.
  const previewCenter = scrollable
    ? `calc(1rem + ${(first + displayedIndex + 0.5) * itemSize - offset}px)`
    : `calc(50% + ${(displayedIndex + 0.5 - visible.length / 2) * itemSize}px)`;
  const rowTemplate = visible.length
    ? `repeat(${visible.length}, ${itemSize}px)`
    : undefined;
  const isHorizontal = orientation === "horizontal";

  const selectItem = (id: string) => {
    if (activeId === undefined) setInternalActiveId(id);
    onActiveChange?.(id);
  };

  return (
    <motion.div
      layoutRoot
      ref={rootRef}
      onBlur={(event) => {
        // Both tick sources leave with the focus: a tap does not always land
        // focus, but when it does, tabbing away must not strand the card.
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedId(null);
          setPinnedId(null);
        }
      }}
      className={cn(
        "isolate relative flex w-full overflow-visible",
        isHorizontal
          ? "min-h-64 flex-col items-center justify-center"
          : "min-h-80",
        className,
      )}
    >
      <nav
        ref={nav}
        aria-label={label}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocusedId(null);
        }}
        onScroll={
          scrollable
            ? (event) => setOffset(event.currentTarget.scrollTop)
            : undefined
        }
        onKeyDown={
          windowed
            ? (event) => {
                const index = Number(
                  (event.target as HTMLElement).dataset.railIndex,
                );
                if (!Number.isInteger(index)) return;
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : event.key === "ArrowDown"
                        ? index + 1
                        : event.key === "ArrowUp"
                          ? index - 1
                          : undefined;
                if (next === undefined) return;
                event.preventDefault();
                if (!items[next]) return;
                const node = event.currentTarget;
                const button = node.querySelector<HTMLElement>(
                  `[data-rail-index="${next}"]`,
                );
                if (button) button.focus();
                else {
                  focus.current = next;
                  node.scrollTop = next * itemSize - node.clientHeight / 2;
                  setOffset(node.scrollTop);
                }
              }
            : undefined
        }
        onPointerLeave={(event) => {
          // A touch pointer leaves on lift, which would clear the tick the tap
          // just chose - that one is cleared by the outside tap instead.
          if (hover.leave(event)) setHoveredId(null);
        }}
        style={
          isHorizontal
            ? { gridTemplateColumns: rowTemplate }
            : {
                gridTemplateRows: scrollable
                  ? `${first * itemSize}px ${rowTemplate} ${(items.length - first - visible.length) * itemSize}px`
                  : rowTemplate,
              }
        }
        className={cn(
          "relative z-10 grid shrink-0",
          isHorizontal
            ? "h-12 w-fit max-w-full self-center justify-center"
            : "w-12 content-center",
          railClassName,
          scrollable &&
            "content-start overflow-y-auto overscroll-contain [overflow-anchor:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
      >
        {scrollable && <span aria-hidden="true" />}
        {ticks.map((item, index) => {
          const retained = index === visible.length;
          const logicalIndex = retained ? focused : first + index;
          const tabIndex = scrollable
            ? logicalIndex === tabStop
              ? 0
              : -1
            : undefined;
          const selected = item.id === selectedId;
          const highlighted = item.id === highlightedId;
          const distance =
            retained || highlightedIndex < 0
              ? Number.POSITIVE_INFINITY
              : Math.abs(index - highlightedIndex);
          const scale = highlighted
            ? 1
            : item.id === displayedId
              ? 0.8
              : distance === 1
                ? 0.68
                : distance === 2
                  ? 0.44
                  : 0.25;

          const itemContent = (
            <RailTick horizontal={isHorizontal} scale={scale} />
          );

          const sharedClassName = cn(
            "relative flex text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            isHorizontal
              ? "h-12 w-6 items-end justify-center"
              : "h-6 w-12 items-center",
          );
          const sharedStyle = retained
            ? {
                height: itemSize,
                position: "absolute" as const,
                top: logicalIndex * itemSize,
              }
            : isHorizontal
              ? { width: itemSize }
              : { height: itemSize };
          const handlePointerEnter = (event: PointerEvent<HTMLElement>) => {
            if (hover.enter(event)) setHoveredId(item.id);
          };
          const handlePointerDown = (event: PointerEvent<HTMLElement>) => {
            tap.start(event, pinnedId === item.id);
            setFocusedId(null);
          };
          // A gesture the platform takes away sends no click, and a key press
          // starts an activation that never had a pointer behind it: either
          // one leaves a record the next click would read as a tap of its own.
          const dropGesture = () => tap.drop();
          const handleFocus = (currentTarget: HTMLElement) => {
            if (currentTarget.matches(":focus-visible")) {
              setFocusedId(item.id);
            }
          };
          const handleSelect = (event: MouseEvent<HTMLElement>) => {
            const gesture = tap.take();
            const tapped = gesture !== null && gesture.pointerType !== "mouse";

            if (tapped) {
              // A link would otherwise show its preview and leave the page in
              // the same tap, so the card is never read: the first tap lights
              // the tick, the second follows the link.
              if (item.href && !gesture.state) {
                event.preventDefault();
                setPinnedId(item.id);
                return;
              }
              setPinnedId(item.id);
            }

            selectItem(item.id);
            windowed?.scrollTo(logicalIndex);
            onItemSelect?.(item);
          };

          return item.href ? (
            <a
              key={item.id}
              data-slot="preview-rail-item"
              data-rail-index={windowed ? logicalIndex : undefined}
              tabIndex={tabIndex}
              href={item.href}
              target={item.target}
              rel={
                item.rel ??
                (item.target === "_blank" ? "noreferrer noopener" : undefined)
              }
              aria-label={item.ariaLabel ?? item.label}
              aria-current={selected ? "page" : undefined}
              onPointerEnter={handlePointerEnter}
              onPointerDown={handlePointerDown}
              onPointerCancel={dropGesture}
              onKeyDown={dropGesture}
              onFocus={(event) => handleFocus(event.currentTarget)}
              onClick={handleSelect}
              style={sharedStyle}
              className={sharedClassName}
            >
              {itemContent}
            </a>
          ) : (
            <button
              key={item.id}
              data-slot="preview-rail-item"
              data-rail-index={windowed ? logicalIndex : undefined}
              tabIndex={tabIndex}
              type="button"
              aria-label={item.ariaLabel ?? item.label}
              aria-current={selected ? "location" : undefined}
              onPointerEnter={handlePointerEnter}
              onPointerDown={handlePointerDown}
              onPointerCancel={dropGesture}
              onKeyDown={dropGesture}
              onFocus={(event) => handleFocus(event.currentTarget)}
              onClick={handleSelect}
              style={sharedStyle}
              className={sharedClassName}
            >
              {itemContent}
            </button>
          );
        })}
        {scrollable && <span aria-hidden="true" />}
      </nav>

      {showPreview && (!windowed || previews.length > 0) ? (
        <div
          aria-hidden="true"
          style={
            isHorizontal
              ? { gridTemplateColumns: rowTemplate }
              : windowed
                ? {
                    top: `clamp(var(--preview-inset, 0px), ${previewCenter}, 100% - var(--preview-inset, 0px))`,
                    bottom: "auto",
                  }
                : { gridTemplateRows: rowTemplate }
          }
          className={cn(
            "pointer-events-none absolute z-50 grid",
            isHorizontal
              ? "top-1/2 left-1/2 h-5 w-fit max-w-full -translate-x-1/2 -translate-y-1/2 justify-center"
              : previewSide === "before"
                ? "inset-y-0 right-16 left-4 content-center"
                : "inset-y-0 right-4 left-16 content-center",
            previewContainerClassName,
          )}
        >
          {previews.map((item) => (
            <div
              key={item.id}
              style={
                isHorizontal
                  ? { width: itemSize }
                  : { height: windowed ? 0 : itemSize }
              }
              className={cn(
                "relative flex items-center",
                isHorizontal ? "justify-center" : undefined,
              )}
            >
              {item.id === displayedId ? (
                <div
                  className={cn(
                    isHorizontal
                      ? "absolute bottom-12 left-1/2 w-72 -translate-x-1/2"
                      : cn(
                          "w-full max-w-sm",
                          previewSide === "before" && "ml-auto",
                        ),
                    previewClassName,
                  )}
                >
                  <motion.div
                    layoutId={`preview-rail-card-${uid}`}
                    transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
                  >
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={item.id}
                        initial={
                          reduce
                            ? { opacity: 0 }
                            : { opacity: 0, y: 4, filter: "blur(6px)" }
                        }
                        animate={
                          reduce
                            ? { opacity: 1 }
                            : { opacity: 1, y: 0, filter: "blur(0px)" }
                        }
                        exit={
                          reduce
                            ? { opacity: 0 }
                            : {
                                opacity: 0,
                                y: -2,
                                filter: "blur(4px)",
                                transition: {
                                  duration: 0.12,
                                  ease: EASE_OUT,
                                },
                              }
                        }
                        transition={{
                          duration: reduce ? 0 : 0.18,
                          ease: EASE_OUT,
                        }}
                      >
                        {renderPreview ? (
                          renderPreview(item)
                        ) : (
                          <PreviewRailCard item={item} />
                        )}
                      </motion.div>
                    </AnimatePresence>
                  </motion.div>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {children ? (
        <div className="min-h-0 min-w-0 flex-1">{children}</div>
      ) : null}
    </motion.div>
  );
}
