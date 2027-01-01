import { type TouchEvent, useRef } from "react";

type Swipe = {
  x: number;
  y: number;
  offset: number;
  threshold: number;
  reduced: boolean;
};

/** Touch-only dismissal for a fitted preview. The surface owns vertical drag. */
export function useSwipeDown(dismiss?: () => void) {
  const swipe = useRef<Swipe | null>(null);

  function reset(surface: HTMLElement) {
    const drag = swipe.current;
    swipe.current = null;
    if (!drag?.offset || drag.reduced) return;
    const from = surface.style.transform;
    surface.style.transform = "";
    surface.animate([{ transform: from }, { transform: "none" }], {
      duration: 160,
      easing: "ease-out",
    });
  }

  return {
    onTouchStart(event: TouchEvent<HTMLElement>) {
      reset(event.currentTarget);
      if (
        !dismiss ||
        event.touches.length !== 1 ||
        (window.visualViewport?.scale ?? 1) > 1
      )
        return;
      const { clientX, clientY } = event.touches[0];
      swipe.current = {
        x: clientX,
        y: clientY,
        offset: 0,
        threshold: Math.max(56, Math.min(96, window.innerHeight * 0.12)),
        reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      };
    },
    onTouchMove(event: TouchEvent<HTMLElement>) {
      const drag = swipe.current;
      if (!drag) return;
      const surface = event.currentTarget;
      if (!dismiss || event.touches.length !== 1) return reset(surface);
      const { clientX, clientY } = event.touches[0];
      const dx = Math.abs(clientX - drag.x);
      const dy = clientY - drag.y;
      if (!drag.offset && Math.max(dx, Math.abs(dy)) < 8) return;
      // Abandon horizontal, upward and reversed gestures until the next touch.
      if (dy <= dx * 1.3) return reset(surface);
      drag.offset = dy;
      if (!drag.reduced) surface.style.transform = `translateY(${dy}px)`;
    },
    onTouchCancel(event: TouchEvent<HTMLElement>) {
      reset(event.currentTarget);
    },
    onTouchEnd(event: TouchEvent<HTMLElement>) {
      const drag = swipe.current;
      if (!drag) return;
      const surface = event.currentTarget;
      const { clientX, clientY } = event.changedTouches[0];
      const dy = clientY - drag.y;
      if (
        !dismiss ||
        event.touches.length ||
        !drag.offset ||
        dy < drag.threshold ||
        dy <= Math.abs(clientX - drag.x) * 1.3
      )
        return reset(surface);
      swipe.current = null;
      if (drag.reduced) return dismiss();
      const exit = surface.animate(
        [
          { transform: surface.style.transform, opacity: 1 },
          { transform: `translateY(${drag.offset + 96}px)`, opacity: 0 },
        ],
        { duration: 130, easing: "ease-out", fill: "forwards" },
      );
      exit.onfinish = () => {
        if (surface.isConnected) dismiss();
      };
    },
  };
}
