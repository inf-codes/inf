import reply from "@iconify-icons/ph/arrow-bend-up-left";
import copy from "@iconify-icons/ph/copy-simple";
import quote from "@iconify-icons/ph/quotes";
import { Button } from "@inf.codes/ui/components/button";
import {
  type ChatSelectionActions,
  errorMessage,
  Icon,
  Slot,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { compose, ManualCopy, quoteText } from "./actions";

type Highlight = Pick<
  ChatSelectionActions,
  "messageId" | "turnId" | "role" | "text"
> & {
  range: Range;
  row: HTMLElement;
};

function read(viewport: HTMLElement): Highlight | undefined {
  const selection = document.getSelection();
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  if (!viewport.contains(node)) return;
  // Limit the slot to one rendered message body. Never offer the selection
  // from the draft, a dialog, an activity toolbar or a different chat.
  const element = node instanceof Element ? node : node.parentElement;
  const body = element?.closest(
    "[data-answer], [data-slot=message-bubble-content]",
  );
  const row = body?.closest<HTMLElement>("[data-virtual-row]");
  if (
    !row ||
    element?.closest("[data-subagent],input,textarea,[contenteditable=true]")
  )
    return;
  const { messageId, messageTurn: turnId, from: role } = row.dataset;
  if (!messageId || !turnId || (role !== "user" && role !== "assistant"))
    return;
  const text = selection.toString();
  if (!text.trim()) return;
  return { range, row, messageId, turnId, role, text };
}

function position(bar: HTMLElement, range: Range, viewport: HTMLElement) {
  const bounds = viewport.getBoundingClientRect();
  const visual = window.visualViewport;
  const left = visual?.offsetLeft ?? 0;
  const top = visual?.offsetTop ?? 0;
  const right = left + (visual?.width ?? window.innerWidth);
  const bottom = top + (visual?.height ?? window.innerHeight);
  const box = range.getBoundingClientRect();
  const start = Math.max(bounds.top, top);
  const end = Math.min(bounds.bottom, bottom);
  if (
    !box.height ||
    box.bottom <= start ||
    box.top >= end ||
    box.right < left ||
    box.left > right
  )
    return false;
  const gap = 8;
  const width = bar.offsetWidth;
  const height = bar.offsetHeight;
  const clamp = (n: number, min: number, max: number) =>
    Math.max(min, Math.min(n, max));
  const above = box.top - height - gap;
  const y =
    above >= start
      ? above
      : box.bottom + gap + height <= end
        ? box.bottom + gap
        : start + gap;
  bar.style.left =
    clamp((box.left + box.right - width) / 2, left + gap, right - width - gap) +
    "px";
  bar.style.top = clamp(y, top + gap, bottom - height - gap) + "px";
  return true;
}

/** One listener per mounted timeline, independent of the number of messages. */
export function SelectionActions({
  viewport,
  chatId,
  canCompose,
}: {
  viewport: RefObject<HTMLElement | null>;
  chatId: string;
  canCompose: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [active, setActive] = useState<Highlight>();
  const [manual, setManual] = useState<string>();
  const [problem, setProblem] = useState("");
  const bar = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    let dragging = false;
    let frame = 0;
    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (dragging || !viewport.current) return;
        setProblem("");
        setActive(read(viewport.current));
      });
    }
    function down(event: PointerEvent) {
      if (
        !(event.target instanceof Node) ||
        bar.current?.contains(event.target)
      )
        return;
      cancelAnimationFrame(frame);
      setActive(undefined);
      dragging =
        event.pointerType === "mouse" &&
        !!viewport.current?.contains(event.target);
    }
    function finish() {
      if (!dragging) return;
      dragging = false;
      update();
    }
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    window.addEventListener("blur", finish);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      window.removeEventListener("blur", finish);
    };
  }, [viewport]);

  const live = useRef<Highlight>(undefined);
  useLayoutEffect(() => {
    const element = bar.current;
    const container = viewport.current;
    if (!active || !element || !container) return;
    live.current = active;
    const place = () => {
      if (
        !container.contains(active.row) ||
        !position(element, active.range, container)
      )
        setActive(undefined);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.key === "Tab" &&
        !event.shiftKey &&
        container.contains(document.activeElement)
      ) {
        event.preventDefault();
        element
          .querySelector<HTMLElement>("button:enabled")
          ?.focus({ preventScroll: true });
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (element.contains(document.activeElement))
        container.focus({ preventScroll: true });
      setActive(undefined);
      document.getSelection()?.removeAllRanges();
    };
    place();
    const observer = new ResizeObserver(place);
    for (const node of [element, container, active.row]) observer.observe(node);
    document.addEventListener("scroll", place, true);
    document.addEventListener("keydown", onKey, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      live.current = undefined;
      observer.disconnect();
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("keydown", onKey, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [active, viewport]);

  if (manual !== undefined)
    return <ManualCopy text={manual} close={() => setManual(undefined)} />;
  if (!active) return null;
  const { text, role, messageId, turnId } = active;
  function dismiss() {
    if (live.current !== active) return;
    live.current = undefined;
    setActive(undefined);
    const selection = document.getSelection();
    if (selection?.rangeCount && selection.getRangeAt(0) === active?.range)
      selection.removeAllRanges();
  }
  function insertText(value: string) {
    if (
      !canCompose ||
      live.current !== active ||
      !active?.row.isConnected ||
      !value.trim()
    )
      return false;
    try {
      compose(chatId, value);
      dismiss();
      return true;
    } catch (reason) {
      setProblem(errorMessage(reason));
      return false;
    }
  }
  async function copySelection() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (live.current === active) setManual(text);
    }
    dismiss();
  }
  const quotation = quoteText(text);
  const context: ChatSelectionActions = {
    text,
    quotation,
    role,
    messageId,
    turnId,
    chatId,
    canCompose,
    insertText,
    dismiss,
  };
  return createPortal(
    <fieldset
      ref={bar}
      aria-label={tr("Text selection")}
      className="fixed top-0 left-0 z-50 m-0 flex max-h-[45dvh] w-max min-w-0 max-w-[calc(100vw-16px)] flex-wrap items-center gap-0.5 overflow-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg select-none"
      onMouseDown={(event) => event.preventDefault()}
    >
      {canCompose && (
        <>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="pointer-coarse:h-10 max-[365px]:[&>[aria-hidden]]:hidden!"
            onClick={() => insertText(quotation)}
          >
            <Icon glyph={quote} size={15} />
            {tr("Quote")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="pointer-coarse:h-10 max-[365px]:[&>[aria-hidden]]:hidden!"
            onClick={() => insertText(`${quotation}\n\n`)}
          >
            <Icon glyph={reply} size={15} />
            {tr("Reply")}
          </Button>
        </>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="pointer-coarse:h-10 max-[365px]:[&>[aria-hidden]]:hidden!"
        onClick={copySelection}
      >
        <Icon glyph={copy} size={15} />
        {tr("Copy")}
      </Button>
      <Slot name="chat.selection.actions/v1" context={context} />
      {problem && (
        <p role="alert" className="max-w-64 px-2 text-xs text-danger">
          {problem}
        </p>
      )}
    </fieldset>,
    document.body,
  );
}
