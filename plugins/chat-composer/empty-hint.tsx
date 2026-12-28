import type { PromptInputProps } from "@inf.codes/ui/agents/prompt-input";
import {
  type ButtonHTMLAttributes,
  createContext,
  type PointerEvent,
  type ReactNode,
  type TouchEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ChatSurface, Draft } from "../chats/model";

export interface EmptyHint {
  text: string;
  description: string;
  current(): boolean;
  render(
    insert: ButtonHTMLAttributes<HTMLButtonElement>,
    dismiss: () => void,
  ): ReactNode;
  dismiss(): void;
}

// Only the composer edits the draft. The slot receives no text, DOM node or
// submit callback, and loses its offer as soon as the editor is occupied.
export const EmptyHintTarget = createContext<
  ((hint?: EmptyHint) => void) | null
>(null);

function empty(draft: Draft) {
  return (
    draft.status === "idle" &&
    !draft.text &&
    !draft.files?.length &&
    !draft.skills
  );
}

export function useEmptyHint(
  enabled: boolean,
  draft: Draft,
  update: ChatSurface["update"],
  select: (position: number) => void,
) {
  const [offer, setOffer] = useState<EmptyHint>();
  const [publish] = useState(() => {
    // Typing and the slot's cleanup both withdraw the same offer. Queue one
    // update with the input event, never a second commit after the edit.
    let active: EmptyHint | undefined;
    return (next?: EmptyHint) => {
      if (next === active) return;
      active = next;
      setOffer(next);
    };
  });
  const [composing, setComposing] = useState(false);
  const accepted = useRef<Draft | null>(null);
  const target = enabled && !composing && empty(draft) ? publish : null;
  const hint = target && offer;
  const description = useId();
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    time: number;
    // Only a gesture that began on the insert button can count as a tap.
    tap?: boolean;
  } | null>(null);

  function cancel() {
    gesture.current = null;
  }

  useLayoutEffect(() => cancel, [hint]);
  // A controlled textarea has no native undo entry for an external value.
  // Relinquish undo as soon as the user edits or another draft takes over.
  useLayoutEffect(() => {
    if (draft !== accepted.current || !enabled) accepted.current = null;
  }, [draft, enabled]);

  useEffect(() => {
    if (!hint) return;
    // A second finger can land outside the editor.
    const extra = (event: globalThis.TouchEvent) => {
      if (event.touches.length > 1) cancel();
    };
    window.addEventListener("touchstart", extra, { passive: true });
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("touchstart", extra);
      window.removeEventListener("blur", cancel);
    };
  }, [hint]);

  function dismiss() {
    cancel();
    if (!hint?.current()) return false;
    publish(undefined);
    hint.dismiss();
    return true;
  }

  function accept() {
    if (
      !hint?.current() ||
      !document.hasFocus() ||
      document.hidden ||
      window.getSelection()?.isCollapsed === false
    )
      return false;
    const next: Draft = { text: hint.text, status: "idle" };
    accepted.current = next;
    select(hint.text.length);
    update((latest) => (empty(latest) ? next : latest));
    dismiss();
    return true;
  }

  function available(input: HTMLTextAreaElement) {
    return (
      hint &&
      !input.value &&
      !input.readOnly &&
      !input.disabled &&
      input.selectionStart === input.selectionEnd &&
      window.getSelection()?.isCollapsed !== false
    );
  }

  function track(id: number, x: number, y: number, time: number) {
    const start = gesture.current;
    if (
      !start ||
      start.id !== id ||
      time - start.time > 1000 ||
      Math.abs(y - start.y) > 24 ||
      x < start.x - 8
    ) {
      cancel();
      return false;
    }
    // A native click can still follow a short drag or a return to the start.
    if (start.tap && Math.hypot(x - start.x, y - start.y) > 6)
      start.tap = false;
    return x - start.x >= 48;
  }

  function trackEditor(event: TouchEvent<HTMLTextAreaElement>) {
    const finger = event.changedTouches[0];
    if (
      !finger ||
      event.touches.length > 1 ||
      !available(event.currentTarget)
    ) {
      cancel();
      return false;
    }
    return track(
      finger.identifier,
      finger.clientX,
      finger.clientY,
      event.timeStamp,
    );
  }

  function trackButton(event: PointerEvent<HTMLButtonElement>) {
    return (
      gesture.current?.tap !== undefined &&
      track(event.pointerId, event.clientX, event.clientY, event.timeStamp)
    );
  }

  const props: PromptInputProps = {
    onKeyDown: (event) => {
      if (
        accepted.current !== draft ||
        composing ||
        event.defaultPrevented ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        (event.code !== "KeyZ" && event.key.toLowerCase() !== "z") ||
        event.currentTarget.value !== draft.text
      )
        return;
      event.preventDefault();
      update((latest) => (latest === draft ? { ...draft, text: "" } : latest));
    },
    onCompositionStart: () => {
      cancel();
      setComposing(true);
    },
    onCompositionEnd: () => setComposing(false),
    onBlur: () => {
      cancel();
      setComposing(false);
    },
  };
  if (hint) {
    const insert: ButtonHTMLAttributes<HTMLButtonElement> = {
      onPointerDown(event) {
        cancel();
        if (!event.isPrimary || event.button !== 0) return;
        // Keep the text cursor and mobile keyboard in place.
        event.preventDefault();
        gesture.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          time: event.timeStamp,
          tap: true,
        };
      },
      onPointerMove: trackButton,
      onPointerUp(event) {
        if (trackButton(event) && event.pointerType === "touch") accept();
      },
      onPointerCancel: cancel,
      onContextMenu: cancel,
      onClick(event) {
        // Keyboard and assistive activation have no preceding pointer press.
        const intentional = event.detail === 0 || gesture.current?.tap;
        cancel();
        if (intentional) accept();
      },
    };
    props.emptyHint = (
      <>
        {hint.render(insert, dismiss)}
        <span className="sr-only" role="status" id={description}>
          {hint.description}
        </span>
      </>
    );
    props["aria-describedby"] = description;
    props["aria-keyshortcuts"] = "Tab ArrowRight Escape";
    props.onKeyDown = (event) => {
      cancel();
      if (
        (event.key !== "Escape" &&
          event.key !== "Tab" &&
          event.key !== "ArrowRight") ||
        event.defaultPrevented ||
        event.repeat ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        !available(event.currentTarget)
      )
        return;
      if (event.key === "Escape" ? dismiss() : accept()) event.preventDefault();
    };
    props.style = { touchAction: "pan-y pinch-zoom" };
    props.onTouchStart = (event) => {
      cancel();
      const finger = event.touches[0];
      if (
        !finger ||
        event.touches.length !== 1 ||
        event.defaultPrevented ||
        finger.clientX < 24 ||
        finger.clientX > window.innerWidth - 24 ||
        !available(event.currentTarget)
      )
        return;
      gesture.current = {
        id: finger.identifier,
        x: finger.clientX,
        y: finger.clientY,
        time: event.timeStamp,
      };
    };
    props.onTouchMove = trackEditor;
    props.onTouchEnd = (event) => {
      if (
        trackEditor(event) &&
        !event.touches.length &&
        !event.defaultPrevented
      )
        accept();
      cancel();
    };
    props.onTouchCancel = cancel;
    props.onContextMenu = cancel;
    props.onDragStart = cancel;
    props.onBeforeInput = cancel;
  }
  return { target, props, clear: hint ? publish : undefined };
}
