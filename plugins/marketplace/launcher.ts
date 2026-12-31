type Gesture = "keyboard" | "press";

const interactive =
  "button, a, input, textarea, select, summary, label, [contenteditable], [role=button], [role=dialog], [role=menuitem], [role=tab]";

export function listen(target: Window, launch: (gesture: Gesture) => void) {
  const listeners = new AbortController();
  const { signal } = listeners;
  const options = { signal };
  let start: PointerEvent | undefined;
  let timer: number | undefined;

  function cancel() {
    target.clearTimeout(timer);
    start = undefined;
  }

  target.addEventListener(
    "pointerdown",
    (event) => {
      cancel();
      const element = event.target as Element | null;
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        !event.isPrimary ||
        element?.closest?.(interactive)
      ) {
        return;
      }
      start = event;
      timer = target.setTimeout(() => launch("press"), 600);
    },
    options,
  );
  target.addEventListener(
    "pointermove",
    (event) => {
      if (!start || event.pointerId !== start.pointerId) return;
      if (
        Math.hypot(
          event.clientX - start.clientX,
          event.clientY - start.clientY,
        ) > 10
      )
        cancel();
    },
    options,
  );
  target.addEventListener(
    "contextmenu",
    (event) => {
      if (start?.pointerType === "touch") event.preventDefault();
    },
    options,
  );
  target.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.defaultPrevented &&
        !event.isComposing &&
        !event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.code === "KeyP"
      ) {
        event.preventDefault();
        cancel();
        launch("keyboard");
      }
    },
    options,
  );
  target.addEventListener("pointercancel", cancel, options);
  target.addEventListener("pointerup", cancel, options);
  target.addEventListener("scroll", cancel, { signal, capture: true });
  target.addEventListener("blur", cancel, options);
  return () => {
    cancel();
    listeners.abort();
  };
}
