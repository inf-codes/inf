"use client";
// beui.dev/components/agents/message-scroller

import { ArrowDown } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ComponentPropsWithRef,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "../../../lib/utils";
import { EASE_OUT } from "../../lib/ease";
import { useMessages } from "../../lib/i18n";
import { PreviewRail, type PreviewRailItem } from "../motion/preview-rail";
import { Tooltip } from "../motion/tooltip";

// The jump button rises in from the bottom edge and drops back out, faster.
const JUMP_IN = { duration: 0.2, ease: EASE_OUT } as const;
const JUMP_OUT = { duration: 0.14, ease: EASE_OUT } as const;

export const messageScrollerMessages = {
  label: "Conversation",
  jumpToLatest: "Jump to latest",
  navigationLabel: "Message navigation",
  preview: "Message",
  goToUser: "Go to user message {index} of {total}",
  goToAssistant: "Go to assistant message {index} of {total}",
  goToMessage: "Go to conversation message {index} of {total}",
};

export type MessageScrollerMessages = typeof messageScrollerMessages;

const PREVIEW_TITLE_LENGTH = 56;
const PREVIEW_DESCRIPTION_LENGTH = 88;

// Keep rail navigation centered above controls that overlay the scrollport.
function visibleHeight(viewport: HTMLElement) {
  const inset = Number.parseFloat(
    getComputedStyle(viewport).scrollPaddingBottom,
  );
  return viewport.clientHeight - (inset || 0);
}

function truncateMessageText(text: string, limit: number) {
  if (text.length <= limit) return text;
  const excerpt = text.slice(0, limit);
  const boundary = excerpt.lastIndexOf(" ");
  return `${excerpt.slice(0, boundary > limit * 0.65 ? boundary : limit).trim()}…`;
}

function getMessageText(message: HTMLElement) {
  const surface =
    message.querySelector<HTMLElement>(
      '[data-slot="message-bubble-content"]',
    ) ??
    message.querySelector<HTMLElement>('[data-slot="message-content"]') ??
    message;
  return (surface.textContent ?? "").replace(/\s+/g, " ").trim();
}

function getMessagePreview(
  message: HTMLElement | string,
  emptyLabel: string,
  assistantResponse?: HTMLElement | string,
) {
  const text = typeof message === "string" ? message : getMessageText(message);
  const response =
    typeof assistantResponse === "string"
      ? assistantResponse
      : assistantResponse && getMessageText(assistantResponse);
  if (!text) {
    return { label: emptyLabel, description: undefined };
  }

  if (text.length <= PREVIEW_TITLE_LENGTH) {
    const responseText = response;
    return {
      label: text,
      description: responseText
        ? truncateMessageText(responseText, PREVIEW_DESCRIPTION_LENGTH)
        : undefined,
    };
  }

  const titleExcerpt = text.slice(0, PREVIEW_TITLE_LENGTH);
  const titleBoundary = titleExcerpt.lastIndexOf(" ");
  const titleEnd =
    titleBoundary > PREVIEW_TITLE_LENGTH * 0.65
      ? titleBoundary
      : PREVIEW_TITLE_LENGTH;
  const label = `${text.slice(0, titleEnd).trim()}…`;
  const responseText = response ?? text.slice(titleEnd).trim();
  return {
    label,
    description: responseText
      ? truncateMessageText(responseText, PREVIEW_DESCRIPTION_LENGTH)
      : undefined,
  };
}

export interface MessageScrollerProps extends ComponentPropsWithRef<"div"> {
  /** Keep streamed output pinned while the reader remains near the end. */
  followOutput?: boolean;
  /** Distance from the end that still counts as following the output. */
  followThreshold?: number;
  /** Smoothly follow growing content. */
  smooth?: boolean;
  /** Reports when the reader leaves or returns to the live edge. */
  onFollowChange?: (following: boolean) => void;
  /** Accessible label for the scrollable transcript. */
  label?: string;
  /** Marks the transcript as waiting for more streamed content. */
  busy?: boolean;
  /** Adds a compact rail for navigating between rendered Message rows. */
  navigation?: "rail";
  /** Use logical rows instead of walking the DOM of a windowed transcript. */
  history?: {
    items: readonly { id: string; from: "user" | "assistant"; text?: string }[];
    active: number;
    following: boolean;
    overflow: boolean;
    height: number;
    scrollTo(index: number): void;
  };
  /** Shows a button back to the latest message once the reader scrolls up. Default true. */
  jumpButton?: boolean;
  /** Accessible label for the optional message navigation rail. */
  navigationLabel?: string;
  /** Classes merged onto the scrolling viewport. */
  viewportClassName?: string;
  /** Classes merged onto the log element that wraps the messages. */
  contentClassName?: string;
  /** Classes merged onto the navigation rail, used with `navigation="rail"`. */
  railClassName?: string;
  /** Ref to the scrolling viewport element. */
  viewportRef?: Ref<HTMLElement>;
  /** Extra props for the scrolling viewport. Its event handlers still run. */
  viewportProps?: Omit<
    ComponentPropsWithRef<"section">,
    "children" | "className" | "ref"
  >;
  /** Extra props for the log element that wraps the messages. */
  contentProps?: Omit<
    ComponentPropsWithRef<"div">,
    "children" | "className" | "ref"
  >;
  /** Override any built-in string. */
  labels?: Partial<MessageScrollerMessages>;
}

export function MessageScroller({
  followOutput = true,
  followThreshold = 56,
  smooth = true,
  onFollowChange,
  label,
  busy,
  navigation,
  history,
  jumpButton = true,
  navigationLabel,
  viewportClassName,
  contentClassName,
  railClassName,
  viewportRef: externalViewportRef,
  viewportProps,
  contentProps,
  className,
  children,
  labels,
  ...props
}: MessageScrollerProps) {
  const reduce = useReducedMotion() ?? false;
  const t = useMessages("messageScroller", messageScrollerMessages, labels);
  // Read by the stable rail sync so inline `labels` don't rebuild it each render.
  const tRef = useRef(t);
  const viewportRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(followOutput);
  const programmaticScrollRef = useRef(false);
  const pendingScroll = useRef<(() => void) | null>(null);
  const lastExtent = useRef(0);
  const frameRef = useRef<number | undefined>(undefined);
  const railFrameRef = useRef<number | undefined>(undefined);
  const railIdRef = useRef(new WeakMap<HTMLElement, string>());
  const railIdCounterRef = useRef(0);
  const railTargetsRef = useRef(new Map<string, HTMLElement>());
  const [railItems, setRailItems] = useState<PreviewRailItem[]>([]);
  const [activeRailId, setActiveRailId] = useState("");
  const [domOverflow, setRailOverflowing] = useState(false);
  const hasRail = !!history || navigation === "rail";
  const railOverflowing = history
    ? history.overflow && history.items.length > 1
    : domOverflow;
  const logicalItems = history?.items;
  const logicalRail = useMemo(() => {
    if (!logicalItems) return;
    const items: PreviewRailItem[] = [];
    let answer: string | undefined;
    const total = logicalItems.length;
    for (let index = total - 1; index >= 0; index--) {
      const row = logicalItems[index];
      const next = row.from === "user" ? answer : undefined;
      // Generate excerpts on demand. A stream update should never rescan the log.
      function preview() {
        const live =
          row.text === undefined
            ? contentRef.current?.querySelector<HTMLElement>(
                "[data-live-reply]",
              )
            : null;
        return getMessagePreview(row.text ?? live ?? "", t("preview"), next);
      }
      let accessible: string | undefined;
      items[index] = {
        id: row.id,
        get label() {
          return preview().label;
        },
        get description() {
          return preview().description;
        },
        get ariaLabel() {
          accessible ??= t(row.from === "user" ? "goToUser" : "goToAssistant", {
            index: index + 1,
            total,
          });
          return accessible;
        },
      };
      if (row.from === "assistant") answer = row.text;
    }
    return items;
  }, [logicalItems, t]);
  // Mirrors followingRef for rendering: the jump button shows while false.
  const [atLiveEdge, setAtLiveEdge] = useState(true);
  const {
    onScroll: onViewportScroll,
    onWheel: onViewportWheel,
    onTouchStart: onViewportTouchStart,
    onKeyDown: onViewportKeyDown,
    ...restViewportProps
  } = viewportProps ?? {};

  const setViewportRef = useCallback(
    (node: HTMLElement | null) => {
      viewportRef.current = node;
      if (typeof externalViewportRef === "function") {
        externalViewportRef(node);
      } else if (externalViewportRef) {
        externalViewportRef.current = node;
      }
    },
    [externalViewportRef],
  );

  const setFollowing = useCallback(
    (next: boolean) => {
      if (followingRef.current === next) return;
      followingRef.current = next;
      setAtLiveEdge(next);
      onFollowChange?.(next);
    },
    [onFollowChange],
  );

  const updateActiveRailItem = useCallback(() => {
    if (navigation !== "rail") return;
    const viewport = viewportRef.current;
    const targets = [...railTargetsRef.current.entries()];
    if (!viewport || targets.length === 0) return;

    const viewportRect = viewport.getBoundingClientRect();
    if (viewport.scrollTop <= followThreshold) {
      const firstId = targets[0]?.[0] ?? "";
      setActiveRailId((current) => (current === firstId ? current : firstId));
      return;
    }

    const distanceFromEnd =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    if (distanceFromEnd <= followThreshold) {
      const lastId = targets.at(-1)?.[0] ?? "";
      setActiveRailId((current) => (current === lastId ? current : lastId));
      return;
    }

    const viewportCenter = viewportRect.top + visibleHeight(viewport) / 2;
    let nearestId = targets[0]?.[0] ?? "";
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (const [id, element] of targets) {
      const rect = element.getBoundingClientRect();
      const messageCenter = rect.top + rect.height / 2;
      const distance = Math.abs(messageCenter - viewportCenter);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestId = id;
      }
    }

    setActiveRailId((current) => (current === nearestId ? current : nearestId));
  }, [followThreshold, navigation]);

  const syncRailItems = useCallback(() => {
    if (navigation !== "rail") return;
    const content = contentRef.current;
    const viewport = viewportRef.current;
    if (!content || !viewport) return;

    const messages = Array.from(
      content.querySelectorAll<HTMLElement>('[data-slot="message"]'),
    );
    const targets = new Map<string, HTMLElement>();
    const nextItems = messages.map((message, index) => {
      let id = railIdRef.current.get(message);
      if (!id) {
        railIdCounterRef.current += 1;
        id = `message-rail-${railIdCounterRef.current}`;
        railIdRef.current.set(message, id);
      }
      targets.set(id, message);
      const sender = message.dataset.from ?? "conversation";
      const assistantResponse =
        sender === "user"
          ? messages
              .slice(index + 1)
              .find((candidate) => candidate.dataset.from === "assistant")
          : undefined;
      const preview = getMessagePreview(
        message,
        tRef.current("preview"),
        assistantResponse,
      );

      return {
        id,
        label: preview.label,
        description: preview.description,
        ariaLabel: tRef.current(
          sender === "user"
            ? "goToUser"
            : sender === "assistant"
              ? "goToAssistant"
              : "goToMessage",
          { index: index + 1, total: messages.length },
        ),
      };
    });

    railTargetsRef.current = targets;
    setRailItems((current) => {
      const unchanged =
        current.length === nextItems.length &&
        current.every(
          (item, index) =>
            item.id === nextItems[index]?.id &&
            item.label === nextItems[index]?.label &&
            item.description === nextItems[index]?.description &&
            item.ariaLabel === nextItems[index]?.ariaLabel,
        );
      return unchanged ? current : nextItems;
    });
    setRailOverflowing(
      viewport.scrollHeight > viewport.clientHeight + 1 && messages.length > 1,
    );
  }, [navigation]);

  const scheduleRailSync = useCallback(() => {
    if (navigation !== "rail") return;
    if (railFrameRef.current) cancelAnimationFrame(railFrameRef.current);
    railFrameRef.current = requestAnimationFrame(() => {
      syncRailItems();
      updateActiveRailItem();
    });
  }, [navigation, syncRailItems, updateActiveRailItem]);

  useLayoutEffect(() => {
    tRef.current = t;
    scheduleRailSync();
  }, [t, scheduleRailSync]);

  // A scroll this component started must not read as the reader scrolling
  // away. A smooth scroll can outlast any fixed guess, so the flag clears on
  // `scrollend`; the timer is the fallback where that event doesn't exist.
  const releaseAfterScroll = useCallback(
    (viewport: HTMLElement, behavior: ScrollBehavior) => {
      pendingScroll.current?.();
      let timer: number;
      const cleanup = () => {
        viewport.removeEventListener("scrollend", release);
        window.clearTimeout(timer);
        pendingScroll.current = null;
      };
      const release = () => {
        programmaticScrollRef.current = false;
        cleanup();
      };
      pendingScroll.current = cleanup;
      const supportsEnd = "onscrollend" in viewport && behavior === "smooth";
      if (supportsEnd) viewport.addEventListener("scrollend", release);
      timer = window.setTimeout(
        release,
        behavior !== "smooth" ? 0 : supportsEnd ? 1200 : 320,
      );
    },
    [],
  );

  const scrollToEnd = useCallback(
    (behavior: ScrollBehavior) => {
      const viewport = viewportRef.current;
      if (!viewport) return;

      programmaticScrollRef.current = true;
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top: viewport.scrollHeight, behavior });
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
      releaseAfterScroll(viewport, behavior);
    },
    [releaseAfterScroll],
  );

  const handleScroll = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport || programmaticScrollRef.current) return;

    // Closing an approval can clamp scrollTop before the resize callback.
    // Stay pinned until the reader actually scrolls away.
    const extent = viewport.scrollHeight - viewport.clientHeight;
    if (followingRef.current && extent !== lastExtent.current) return;
    setFollowing(extent - viewport.scrollTop <= followThreshold);
    updateActiveRailItem();
  }, [followThreshold, setFollowing, updateActiveRailItem]);

  const leaveLiveEdge = useCallback(() => {
    pendingScroll.current?.();
    programmaticScrollRef.current = false;
    const viewport = viewportRef.current;
    if (viewport)
      lastExtent.current = viewport.scrollHeight - viewport.clientHeight;
  }, []);

  useLayoutEffect(() => {
    followingRef.current = followOutput;
    if (logicalItems || !followOutput) return;

    frameRef.current = requestAnimationFrame(() => scrollToEnd("auto"));
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, [followOutput, scrollToEnd, logicalItems]);

  useEffect(() => {
    const content = contentRef.current;
    if (logicalItems || !content || typeof ResizeObserver === "undefined")
      return;

    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() => {
      scheduleRailSync();
      lastExtent.current = viewport.scrollHeight - viewport.clientHeight;
      if (!followOutput || !followingRef.current || !viewport.clientHeight)
        return;
      // Do not restart a smooth animation on every streaming token. Reserve
      // smooth scrolling for explicit navigation by rail or jump button.
      scrollToEnd("auto");
    });
    observer.observe(content);
    observer.observe(viewport);

    return () => observer.disconnect();
  }, [followOutput, scheduleRailSync, scrollToEnd, logicalItems]);

  useEffect(() => {
    if (navigation !== "rail") {
      if (!railTargetsRef.current.size) return;
      railTargetsRef.current.clear();
      setRailItems([]);
      setRailOverflowing(false);
      return;
    }

    const content = contentRef.current;
    const viewport = viewportRef.current;
    if (!content || !viewport) return;

    scheduleRailSync();
    const mutationObserver =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(scheduleRailSync);
    mutationObserver?.observe(content, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(scheduleRailSync);
    resizeObserver?.observe(content);
    resizeObserver?.observe(viewport);

    return () => {
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [navigation, scheduleRailSync]);

  useEffect(
    () => () => {
      pendingScroll.current?.();
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      if (railFrameRef.current) cancelAnimationFrame(railFrameRef.current);
    },
    [],
  );

  const scrollToRailItem = useCallback(
    (item: PreviewRailItem) => {
      const viewport = viewportRef.current;
      const target = railTargetsRef.current.get(item.id);
      if (!viewport || !target) return;

      const lastItem = railItems.at(-1)?.id === item.id;
      setActiveRailId(item.id);
      if (lastItem) {
        setFollowing(true);
        scrollToEnd(reduce || !smooth ? "auto" : "smooth");
        return;
      }

      setFollowing(false);
      programmaticScrollRef.current = true;
      const viewportRect = viewport.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const top =
        viewport.scrollTop +
        targetRect.top -
        viewportRect.top -
        (visibleHeight(viewport) - targetRect.height) / 2;
      const behavior = reduce || !smooth ? "auto" : "smooth";

      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top, behavior });
      } else {
        viewport.scrollTop = top;
      }
      releaseAfterScroll(viewport, behavior);
    },
    [railItems, reduce, releaseAfterScroll, scrollToEnd, setFollowing, smooth],
  );

  const viewport = (
    <section
      ref={setViewportRef}
      aria-label={label ?? t("label")}
      {...restViewportProps}
      onScroll={(event) => {
        if (!history) handleScroll();
        onViewportScroll?.(event);
      }}
      onWheel={(event) => {
        if (!history) leaveLiveEdge();
        onViewportWheel?.(event);
      }}
      onTouchStart={(event) => {
        if (!history) leaveLiveEdge();
        onViewportTouchStart?.(event);
      }}
      onKeyDown={(event) => {
        if (
          history &&
          event.target === event.currentTarget &&
          !event.shiftKey &&
          (event.key === "Home" || event.key === "End")
        ) {
          // Native smooth keyboard scrolling targets the old estimated extent.
          event.preventDefault();
          if (event.key === "Home") event.currentTarget.scrollTop = 0;
          else history.scrollTo(history.items.length - 1);
        }
        if (!history && ["ArrowUp", "PageUp", "Home"].includes(event.key)) {
          leaveLiveEdge();
        }
        onViewportKeyDown?.(event);
      }}
      className={cn(
        "h-full overflow-y-auto overscroll-contain outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        // A rail lives in the existing gutter. Showing it must never move
        // the centered log or change wrapping as a reply grows.
        hasRail
          ? "px-8 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          : "[scrollbar-gutter:stable]",
        viewportClassName,
      )}
    >
      <div
        ref={contentRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-busy={busy}
        className={contentClassName}
        {...contentProps}
      >
        {children}
      </div>
    </section>
  );

  const jumpToLatest = () => {
    if (history) return history.scrollTo(history.items.length - 1);
    setFollowing(true);
    scrollToEnd(reduce || !smooth ? "auto" : "smooth");
  };
  const showJump =
    jumpButton && followOutput && !(history?.following ?? atLiveEdge);

  return (
    <div
      data-slot="message-scroller"
      className={cn("relative min-h-0", hasRail && "overflow-clip", className)}
      {...props}
    >
      {hasRail ? (
        <PreviewRail
          items={railOverflowing ? (logicalRail ?? railItems) : []}
          label={navigationLabel ?? t("navigationLabel")}
          windowed={history}
          activeId={history ? history.items[history.active]?.id : activeRailId}
          onItemSelect={history ? undefined : scrollToRailItem}
          previewSide="before"
          highlightActive
          itemSize={14}
          className="h-full min-h-0"
          previewContainerClassName="right-8 left-3"
          previewClassName="mr-1 w-64 max-w-full [&_[data-slot=preview-rail-card]]:h-20 [&_[data-slot=preview-rail-card]]:overflow-hidden [&_[data-slot=preview-rail-card]]:p-3 [&_[data-slot=preview-rail-title]]:line-clamp-1 [&_[data-slot=preview-rail-title]]:text-xs [&_[data-slot=preview-rail-title]]:leading-4 [&_[data-slot=preview-rail-description]]:line-clamp-2 [&_[data-slot=preview-rail-description]]:text-xs [&_[data-slot=preview-rail-description]]:leading-4"
          railClassName={cn(
            "absolute inset-y-3 right-0 w-8 content-center py-1 [&_[data-slot=preview-rail-item]]:w-full [&_[data-slot=preview-rail-item]]:justify-end [&_[data-slot=preview-rail-item]]:focus-visible:ring-inset [&_[data-slot=preview-rail-tick]]:mr-[min(12.5%,0.25rem)] [&_[data-slot=preview-rail-tick]]:h-px [&_[data-slot=preview-rail-tick]]:w-[min(75%,1rem)] [&_[data-slot=preview-rail-tick]]:origin-right",
            railOverflowing
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0",
            railClassName,
          )}
        >
          {/* Keep the scroll extent under the floating composer, but stop
              painting messages at its top edge, including the gaps between cards. */}
          <div className="h-full overflow-clip">{viewport}</div>
        </PreviewRail>
      ) : (
        viewport
      )}
      {/* Back to the live edge, once the reader has scrolled away from it. */}
      <AnimatePresence>
        {showJump ? (
          <motion.div
            key="jump"
            initial={
              reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.95 }
            }
            animate={{ opacity: 1, y: 0, scale: 1, transition: JUMP_IN }}
            exit={
              reduce
                ? { opacity: 0, transition: JUMP_OUT }
                : { opacity: 0, y: 8, scale: 0.95, transition: JUMP_OUT }
            }
            className="pointer-events-none absolute inset-x-0 bottom-[calc(0.75rem+var(--message-overlap,0px))] flex justify-center"
          >
            <Tooltip content={t("jumpToLatest")} side="top">
              <button
                type="button"
                onClick={jumpToLatest}
                aria-label={t("jumpToLatest")}
                // Card fill and the strong border: it floats over messages
                // that share the background, and must read as a control.
                className="pointer-events-auto inline-flex size-8 items-center justify-center rounded-full border border-(--color-border-strong) bg-card text-muted-foreground shadow-[0_8px_24px_-8px_rgb(0_0_0/0.16)] outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]"
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </button>
            </Tooltip>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
