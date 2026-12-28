import type { HTMLProps } from "@base-ui/react/types";
import { cn } from "cn";
import { spring } from "motion";
import {
  type ComponentProps,
  type CSSProperties,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { MenuItemHighlight } from "../beui/components/motion/menu/menu-item-highlight";
import { EASE_OUT_CSS, SPRING_LAYOUT } from "../beui/lib/ease";
import { useReducedMotion } from "../hooks/use-reduced-motion";
import { Button } from "./button";

export const menuPanelClass =
  "rounded-2xl border border-field-edge bg-popover text-popover-foreground shadow-floating outline-none";

interface PanelState {
  side: string;
  transitionStatus: string | undefined;
  instant: string | undefined;
}

// Same motion as Be UI MenuPanel. Base UI computes the final side and origin
// after collisions, and waits for transitions on this exact element to finish.
export function menuPanelStyle(
  { side, transitionStatus, instant }: PanelState,
  reduce: boolean,
): CSSProperties {
  const opening = transitionStatus === "starting";
  const closing = transitionStatus === "ending";
  const immediate = reduce || !!instant || side === "none";
  const toward =
    side === "top" || side === "left" || side === "inline-start" ? 1 : -1;
  const axis = side === "top" || side === "bottom" ? "Y" : "X";
  const distance = (opening ? 6 : 3) * toward;
  const hidden = closing || (opening && !immediate);

  return {
    transformOrigin: "var(--transform-origin)",
    opacity: hidden ? 0 : 1,
    transform:
      hidden && !immediate
        ? `translate${axis}(${distance}px) scale(${opening ? 0.94 : 0.97})`
        : "none",
    transition:
      immediate || opening
        ? "none"
        : `transform var(--duration-${closing ? "press" : "reveal"}) ${EASE_OUT_CSS}, opacity var(--duration-press) ${EASE_OUT_CSS}`,
    ...(closing && { pointerEvents: "none" }),
  };
}

// Sample Be UI's shared spring once. A CSS transform can then be retargeted
// on the compositor, without a new layout projection on every hovered row.
function rowEasing() {
  if (
    typeof CSS === "undefined" ||
    !CSS.supports("transition-timing-function", "linear(0, 1)")
  ) {
    return EASE_OUT_CSS;
  }
  const motion = spring({ ...SPRING_LAYOUT, keyframes: [0, 1] });
  const stops = Array.from({ length: 16 }, (_, index) =>
    motion.next(index * 30).value.toFixed(4),
  );
  return `linear(${stops.join(",")},1)`;
}

const glide = `transform var(--duration-press) ${rowEasing()}`;
const rowSelector = '[role^="menuitem"],[role="option"],[data-menu-option]';

// One non-interactive layer per scroll container. Scrolling moves the layer
// together with the rows, even during a panel's scale/translate animation.
function RowHighlight({ reduce }: { reduce: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const layoutId = useId();
  useLayoutEffect(() => {
    const layer = ref.current;
    const host = layer?.parentElement;
    if (!layer || !host) return;

    let current: HTMLElement | null = null;
    let pointer = false;
    let geometry = "";

    const place = (animate: boolean) => {
      if (!current) return;
      const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = current;
      const bounds = [offsetTop, offsetLeft, offsetWidth, offsetHeight].join(
        ",",
      );
      if (geometry === bounds) return;
      geometry = bounds;
      layer.style.width = `${offsetWidth}px`;
      layer.style.transition = animate && !reduce ? glide : "none";
      layer.style.transform = `translate3d(${offsetLeft}px, ${offsetTop}px, 0) scaleY(${offsetHeight / 32})`;
      layer.dataset.tone = current.dataset.variant ?? "default";
      layer.style.visibility = "visible";
    };
    const resize = new ResizeObserver(() => place(false));
    resize.observe(host);
    const show = (next: HTMLElement | null) => {
      if (next === current) return;
      const animate = pointer && !!current;
      if (current) resize.unobserve(current);
      geometry = "";
      current = next;
      if (current) {
        resize.observe(current);
        place(animate);
      } else {
        layer.style.visibility = "hidden";
      }
    };
    const rowAt = (target: EventTarget | null) => {
      if (
        !(target instanceof Element) ||
        target.closest("[data-menu-highlights]") !== host
      )
        return null;
      const row = target.closest<HTMLElement>(rowSelector);
      return row &&
        !row.matches("[data-disabled],:disabled,[aria-disabled=true]")
        ? row
        : null;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointer = true;
      const next = rowAt(event.target);
      // A divider is not a new selection. Keep the previous highlight until
      // the pointer reaches the next row instead of clearing it in the gap.
      if (next) show(next);
    };
    const leave = (event: PointerEvent) => {
      if (
        event.pointerType !== "touch" &&
        !current?.hasAttribute("data-popup-open")
      )
        show(null);
    };
    const keyboard = () => {
      pointer = false;
      layer.style.transition = "none";
    };
    const focus = (event: FocusEvent) => {
      if (!pointer) show(rowAt(event.target));
    };
    const blur = (event: FocusEvent) => {
      if (!pointer && !host.contains(event.relatedTarget as Node | null))
        show(null);
    };
    const sync = () => {
      if (current && !host.contains(current)) show(null);
      if (!pointer) {
        // Base UI tracks the index among mounted items. When a window slides,
        // that index can point to a different item while focus stays put.
        const focused = rowAt(document.activeElement);
        const selected = host.querySelector<HTMLElement>("[data-highlighted]");
        if (
          focused &&
          (focused.closest("[data-virtual-row]") ||
            selected?.hasAttribute("data-virtual-row"))
        ) {
          show(focused);
          place(false);
        } else show(rowAt(selected ?? document.activeElement));
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(host, {
      attributes: true,
      attributeFilter: ["data-highlighted"],
      subtree: true,
      childList: true,
    });
    host.addEventListener("pointermove", move, true);
    host.addEventListener("pointerleave", leave);
    host.addEventListener("keydown", keyboard, true);
    host.addEventListener("focusin", focus);
    host.addEventListener("focusout", blur);
    sync();
    return () => {
      resize.disconnect();
      observer.disconnect();
      host.removeEventListener("pointermove", move, true);
      host.removeEventListener("pointerleave", leave);
      host.removeEventListener("keydown", keyboard, true);
      host.removeEventListener("focusin", focus);
      host.removeEventListener("focusout", blur);
    };
  }, [reduce]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-menu-highlight=""
      className="pointer-events-none invisible absolute top-0 left-0 -z-10 h-[32px] origin-top-left isolate data-[tone=destructive]:[&>span]:bg-destructive/10"
    >
      <MenuItemHighlight layoutId={layoutId} reduce={reduce} instant />
    </div>
  );
}

export function MenuHighlights({
  children,
  className,
  ...props
}: ComponentProps<"div">) {
  const reduce = useReducedMotion();
  return (
    <div
      {...props}
      className={cn("relative isolate", className)}
      data-menu-highlights=""
    >
      {children}
      <RowHighlight reduce={reduce} />
    </div>
  );
}

function MenuPanel({
  panel,
  style,
  ...props
}: HTMLProps<HTMLDivElement> & { panel: PanelState; "data-slot"?: string }) {
  const reduce = useReducedMotion();
  const Surface =
    props["data-slot"] === "select-content" ? "div" : MenuHighlights;
  return (
    <Surface
      {...props}
      style={{ ...menuPanelStyle(panel, reduce), ...style }}
    />
  );
}

export function renderMenuPanel(
  props: HTMLProps<HTMLDivElement>,
  state: PanelState,
) {
  return <MenuPanel {...props} panel={state} />;
}

// A normal shadcn button for forms in popovers and sheets. It isn't a
// menuitem, so Tab and focus rings keep working beside inputs and selects.
export function MenuOption({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      {...props}
      variant="ghost"
      data-menu-option=""
      className={cn(
        "relative transition-none hover:bg-transparent dark:hover:bg-transparent",
        className,
      )}
    />
  );
}
