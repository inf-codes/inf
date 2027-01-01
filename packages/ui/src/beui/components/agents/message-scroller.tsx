"use client";

// beui.dev/components/agents/message-scroller

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ComponentPropsWithRef,
  createContext,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ArrowDown } from "../../../components/icons";
import { forwardChatWheel } from "../../../lib/chat-wheel";
import { cn } from "../../../lib/utils";
import { EASE_OUT } from "../../lib/ease";
import { useMessages } from "../../lib/i18n";
import {
  PreviewRail,
  PreviewRailCard,
  type PreviewRailItem,
} from "../motion/preview-rail";
import { Tooltip } from "../motion/tooltip";

// The jump button rises in from the bottom edge and drops back out, faster.
const JUMP_IN = { duration: 0.2, ease: EASE_OUT } as const;
const JUMP_OUT = { duration: 0.14, ease: EASE_OUT } as const;

// A sibling toolbar can host the jump button without taking ownership of
// the scroller's focus, wheel handling or virtual list navigation.
const JumpTarget = createContext<HTMLDivElement | null>(null);
const JumpRef = createContext<Ref<HTMLDivElement>>(null);

export function MessageJumpProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <JumpRef.Provider value={setTarget}>
      <JumpTarget.Provider value={target}>{children}</JumpTarget.Provider>
    </JumpRef.Provider>
  );
}

export function MessageJumpSlot() {
  const ref = useContext(JumpRef);
  return ref ? <div ref={ref} className="shrink-0 empty:hidden" /> : null;
}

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
    message.querySelector<HTMLElement>(
      "[data-state][aria-busy] > [aria-live]",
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

type RailMessage = {
  id: string;
  from: string;
  text?: string | HTMLElement;
};

type DomMessage = RailMessage & { text: HTMLElement };

const MESSAGE = '[data-slot="message"]';

function containsMessage(node: Node) {
  return (
    node instanceof Element &&
    (node.matches(MESSAGE) || node.querySelector(MESSAGE) !== null)
  );
}

function messagesChanged(record: MutationRecord) {
  if (record.type === "attributes") {
    return (
      (record.attributeName === "data-slot" && record.oldValue === "message") ||
      (record.target instanceof Element && record.target.matches(MESSAGE))
    );
  }
  return (
    Array.from(record.addedNodes).some(containsMessage) ||
    Array.from(record.removedNodes).some(containsMessage)
  );
}

// Only an open card depends on message text. Keep its observer local so that
// tokens never rebuild the rail, even when a renderer replaces text nodes.
function MessagePreview({
  message,
  answer,
  fallback,
}: {
  message: string | HTMLElement;
  answer?: string | HTMLElement;
  fallback: string;
}) {
  const read = useCallback(
    () => getMessagePreview(message, fallback, answer),
    [message, fallback, answer],
  );
  const [preview, setPreview] = useState(read);
  useLayoutEffect(() => {
    function refresh() {
      const next = read();
      setPreview((current) =>
        current.label === next.label && current.description === next.description
          ? current
          : next,
      );
    }
    refresh();
    if (typeof MutationObserver === "undefined") return;
    const elements = [message, answer].filter(
      (source) => source instanceof HTMLElement,
    );
    if (!elements.length) return;
    const observer = new MutationObserver(refresh);
    for (const element of elements)
      observer.observe(element, {
        characterData: true,
        childList: true,
        subtree: true,
      });
    return () => observer.disconnect();
  }, [message, answer, read]);
  return <PreviewRailCard item={preview} />;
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
    items: readonly {
      id: string;
      from: "user" | "assistant" | "incoming";
      text?: string;
    }[];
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
  const jumpTarget = useContext(JumpTarget);
  const viewportRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(followOutput);
  const programmaticScrollRef = useRef(false);
  const pendingScroll = useRef<(() => void) | null>(null);
  const lastExtent = useRef(0);
  const frameRef = useRef<number | undefined>(undefined);
  const railIdRef = useRef(new WeakMap<HTMLElement, string>());
  const railIdCounterRef = useRef(0);
  const railTargetsRef = useRef<DomMessage[]>([]);
  const [domMessages, setDomMessages] = useState<RailMessage[]>([]);
  const [activeRailId, setActiveRailId] = useState("");
  const [domOverflow, setRailOverflowing] = useState(false);
  const hasRail = !!history || navigation === "rail";
  const railOverflowing = history
    ? history.overflow && history.items.length > 1
    : domOverflow;
  const logicalItems = history?.items;
  const messages: readonly RailMessage[] = logicalItems ?? domMessages;
  const railItems = useMemo(() => {
    const total = messages.length;
    return messages.map(({ id, from }, index) => {
      let label: string | undefined;
      return {
        id,
        get label() {
          label ??= t(
            from === "user"
              ? "goToUser"
              : from === "assistant"
                ? "goToAssistant"
                : "goToMessage",
            { index: index + 1, total },
          );
          return label;
        },
      };
    });
  }, [messages, t]);

  function renderPreview(item: PreviewRailItem) {
    const index = messages.findIndex((row) => row.id === item.id);
    const message = messages[index];
    if (!message) return null;
    function source(row: RailMessage) {
      return (
        row.text ??
        contentRef.current?.querySelector<HTMLElement>("[data-live-reply]") ??
        ""
      );
    }
    let answer: string | HTMLElement | undefined;
    if (message.from === "user") {
      for (let i = index + 1; i < messages.length; i++) {
        if (messages[i].from !== "assistant") continue;
        answer = source(messages[i]);
        break;
      }
    }
    return (
      <MessagePreview
        message={source(message)}
        answer={answer}
        fallback={t("preview")}
      />
    );
  }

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
    const targets = railTargetsRef.current;
    if (!viewport || targets.length === 0) return;

    const extent = viewport.scrollHeight - viewport.clientHeight;
    // In short transcripts the two edge thresholds can overlap.
    const edge = Math.min(followThreshold, extent / 2);
    if (viewport.scrollTop <= edge) {
      setActiveRailId(targets[0].id);
      return;
    }

    if (extent - viewport.scrollTop <= edge) {
      setActiveRailId(targets[targets.length - 1].id);
      return;
    }

    const viewportCenter =
      viewport.getBoundingClientRect().top + visibleHeight(viewport) / 2;
    let nearestId = targets[0].id;
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (const { id, text: element } of targets) {
      const rect = element.getBoundingClientRect();
      const messageCenter = rect.top + rect.height / 2;
      const distance = Math.abs(messageCenter - viewportCenter);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestId = id;
      }
    }

    setActiveRailId(nearestId);
  }, [followThreshold, navigation]);

  const refreshRailLayout = useCallback(() => {
    const viewport = viewportRef.current;
    if (navigation !== "rail" || logicalItems || !viewport) return;
    setRailOverflowing(
      viewport.scrollHeight > viewport.clientHeight + 1 &&
        railTargetsRef.current.length > 1,
    );
    updateActiveRailItem();
  }, [navigation, logicalItems, updateActiveRailItem]);

  useLayoutEffect(() => {
    if (navigation !== "rail" || logicalItems) {
      if (!railTargetsRef.current.length) return;
      railTargetsRef.current = [];
      setDomMessages([]);
      setRailOverflowing(false);
      return;
    }
    const content = contentRef.current;
    if (!content) return;
    let frame: number | undefined;
    const sync = () => {
      frame = undefined;
      const rows = Array.from(
        content.querySelectorAll<HTMLElement>(MESSAGE),
        (message) => {
          let id = railIdRef.current.get(message);
          if (!id) {
            id = `message-rail-${++railIdCounterRef.current}`;
            railIdRef.current.set(message, id);
          }
          return { id, from: message.dataset.from ?? "", text: message };
        },
      );
      railTargetsRef.current = rows;
      setDomMessages(rows);
      refreshRailLayout();
    };
    frame = requestAnimationFrame(sync);
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            if (frame === undefined && records.some(messagesChanged))
              frame = requestAnimationFrame(sync);
          });
    observer?.observe(content, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-slot", "data-from"],
      attributeOldValue: true,
    });
    return () => {
      observer?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [navigation, logicalItems, refreshRailLayout]);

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
      lastExtent.current = viewport.scrollHeight - viewport.clientHeight;
      // Do not restart a smooth animation on every streaming token. Reserve
      // smooth scrolling for explicit navigation by rail or jump button.
      if (followOutput && followingRef.current && viewport.clientHeight)
        scrollToEnd("auto");
      refreshRailLayout();
    });
    observer.observe(content);
    observer.observe(viewport);

    return () => observer.disconnect();
  }, [followOutput, refreshRailLayout, scrollToEnd, logicalItems]);

  useEffect(
    () => () => {
      pendingScroll.current?.();
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  const scrollToRailItem = useCallback(
    (item: PreviewRailItem) => {
      const viewport = viewportRef.current;
      const target = railTargetsRef.current.find(
        (row) => row.id === item.id,
      )?.text;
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
      data-slot="message-viewport"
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

  // The jump control can reappear under a stationary pointer after a
  // single wheel tick. The rest of the gesture still belongs to the chat.
  const scrollOverJump = useCallback((element: HTMLDivElement | null) => {
    const viewport = viewportRef.current;
    if (element && viewport) return forwardChatWheel(element, viewport);
  }, []);
  const jumpToLatest = () => {
    if (history) return history.scrollTo(history.items.length - 1);
    setActiveRailId(railItems.at(-1)?.id ?? "");
    setFollowing(true);
    scrollToEnd(reduce || !smooth ? "auto" : "smooth");
  };
  const showJump =
    jumpButton && followOutput && !(history?.following ?? atLiveEdge);

  const jump = (
    <AnimatePresence>
      {showJump ? (
        <motion.div
          key="jump"
          ref={scrollOverJump}
          initial={
            reduce || jumpTarget
              ? { opacity: 0 }
              : { opacity: 0, y: 8, scale: 0.95 }
          }
          animate={{ opacity: 1, y: 0, scale: 1, transition: JUMP_IN }}
          exit={
            reduce || jumpTarget
              ? { opacity: 0, transition: JUMP_OUT }
              : { opacity: 0, y: 8, scale: 0.95, transition: JUMP_OUT }
          }
          data-slot="message-jump"
          className={
            jumpTarget
              ? "flex items-center before:h-5 before:border-s before:border-border"
              : "pointer-events-none absolute inset-x-0 bottom-[calc(var(--jump-gap,0.75rem)+var(--message-overlap,0px))] flex justify-center"
          }
        >
          <Tooltip content={t("jumpToLatest")} side="top">
            <button
              type="button"
              // Preserve the draft caret on a pointer click. When activated
              // from the keyboard, return focus before the button exits.
              onMouseDown={(event) => {
                if (event.button === 0) event.preventDefault();
              }}
              onClick={(event) => {
                if (event.detail === 0)
                  viewportRef.current?.focus({ preventScroll: true });
                jumpToLatest();
              }}
              aria-label={t("jumpToLatest")}
              className={cn(
                "pointer-events-auto inline-flex items-center justify-center text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                jumpTarget
                  ? "h-9.5 w-10 rounded-[11px] hover:bg-muted/70"
                  : "size-8 rounded-full border border-(--color-border-strong) bg-card active:scale-[0.97]",
              )}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </button>
          </Tooltip>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );

  return (
    <div
      data-slot="message-scroller"
      data-jump-visible={showJump || undefined}
      className={cn("relative min-h-0", hasRail && "overflow-clip", className)}
      {...props}
    >
      {hasRail ? (
        <PreviewRail
          items={railOverflowing ? railItems : []}
          renderPreview={renderPreview}
          label={navigationLabel ?? t("navigationLabel")}
          windowed={history}
          activeId={history ? history.items[history.active]?.id : activeRailId}
          onItemSelect={history ? undefined : scrollToRailItem}
          previewSide="before"
          highlightActive
          itemSize={14}
          className="h-full min-h-0"
          previewContainerClassName="right-8 left-3 [--preview-inset:min(50%,2.75rem)]"
          previewClassName="mr-1 w-64 max-w-full [&_[data-slot=preview-rail-card]]:h-20 [&_[data-slot=preview-rail-card]]:overflow-hidden [&_[data-slot=preview-rail-card]]:p-3 [&_[data-slot=preview-rail-title]]:line-clamp-1 [&_[data-slot=preview-rail-title]]:text-xs [&_[data-slot=preview-rail-title]]:leading-4 [&_[data-slot=preview-rail-description]]:line-clamp-2 [&_[data-slot=preview-rail-description]]:text-xs [&_[data-slot=preview-rail-description]]:leading-4"
          railClassName={cn(
            "absolute inset-y-3 right-0 w-8 content-center py-1 [&_[data-slot=preview-rail-item]]:w-full [&_[data-slot=preview-rail-item]]:justify-end [&_[data-slot=preview-rail-item]]:focus-visible:ring-inset [&_[data-slot=preview-rail-tick]]:mr-[min(12.5%,0.25rem)] [&_[data-slot=preview-rail-tick]]:h-px [&_[data-slot=preview-rail-tick]]:w-[min(75%,1rem)] [&_[data-slot=preview-rail-tick]]:origin-right",
            railOverflowing
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0",
            railClassName,
          )}
        >
          {viewport}
        </PreviewRail>
      ) : (
        viewport
      )}
      {jumpTarget ? createPortal(jump, jumpTarget) : jump}
    </div>
  );
}
