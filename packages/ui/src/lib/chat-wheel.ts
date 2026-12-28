// A gesture that starts on a floating control or latches onto a horizontal
// scroller may never reach the chat. Redirect only vertical wheel movement.
export function forwardChatWheel(
  surface: HTMLElement,
  viewport: HTMLElement,
  accepts?: (event: WheelEvent) => boolean,
) {
  const onWheel = (event: WheelEvent) => {
    if (
      Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.defaultPrevented ||
      !event.cancelable ||
      (accepts && !accepts(event))
    )
      return;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? Number.parseFloat(getComputedStyle(surface).lineHeight) || 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? viewport.clientHeight -
            (Number.parseFloat(
              getComputedStyle(viewport).scrollPaddingBottom,
            ) || 0)
          : 1;
    event.preventDefault();
    viewport.scrollBy(0, event.deltaY * unit);
  };
  surface.addEventListener("wheel", onWheel, { passive: false });
  return () => surface.removeEventListener("wheel", onWheel);
}
