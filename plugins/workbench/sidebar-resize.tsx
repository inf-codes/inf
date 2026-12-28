import { useTranslation } from "@inf.codes/i18n";
import { memo, useLayoutEffect, useRef, useState } from "react";

const preference = "inf.codes.chat-list.width";
const minimum = 228;
const maximum = 520;

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(preference));
    if (width >= minimum && width <= maximum) return width;
  } catch {
    // Storage can be restricted in a WebView.
  }
}

function save(width?: number) {
  try {
    if (width === undefined) localStorage.removeItem(preference);
    else localStorage.setItem(preference, String(width));
  } catch {
    // Resizing still works for the open sidebar.
  }
}

interface Drag {
  start: number;
  width: number;
  next: number;
  frame?: number;
}

export const SidebarResize = memo(function SidebarResize({
  rightPanel,
}: {
  rightPanel: boolean;
}) {
  const { t } = useTranslation("workbench");
  const grip = useRef<HTMLHRElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preferred, setPreferred] = useState(savedWidth);
  const [limit, setLimit] = useState(maximum);
  const [folded, setFolded] = useState(false);
  const [automatic, setAutomatic] = useState(minimum);
  const auto = preferred === undefined;
  const width = Math.min(preferred ?? automatic, limit);

  useLayoutEffect(() => {
    const sidebar = grip.current?.parentElement;
    const panels = sidebar?.parentElement;
    if (!sidebar || !panels) return;
    const measure = () => {
      const root = document.documentElement;
      setFolded(
        !!root.dataset.verticalBar &&
          !!root.style.getPropertyValue("--bar-division"),
      );
      // Reserve 330px for the editor and 320px for the browser when both are open.
      setLimit(
        Math.max(
          minimum,
          Math.min(maximum, panels.clientWidth - (rightPanel ? 650 : 360)),
        ),
      );
      if (auto) setAutomatic(sidebar.offsetWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panels);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [rightPanel, auto]);

  useLayoutEffect(() => {
    const workbench = grip.current?.closest<HTMLElement>(".workbench");
    if (!workbench || folded) return;
    if (!auto) workbench.style.setProperty("--list", `${width}px`);
    return () => {
      if (drag.current?.frame !== undefined)
        cancelAnimationFrame(drag.current.frame);
      drag.current = null;
      workbench.style.removeProperty("--list");
    };
  }, [width, folded, auto]);

  function clamp(value: number) {
    return Math.max(minimum, Math.min(limit, Math.round(value)));
  }

  function resize(value?: number) {
    const next = value === undefined ? undefined : clamp(value);
    setPreferred(next);
    save(next);
  }

  // Pointer events can arrive faster than the display. Only preview the
  // latest width per frame, then commit a single preference on release.
  function preview(value: number) {
    const element = grip.current;
    const workbench = element?.closest<HTMLElement>(".workbench");
    if (!element || !workbench) return;
    if (auto && value === width) workbench.style.removeProperty("--list");
    else workbench.style.setProperty("--list", `${value}px`);
    element.setAttribute("aria-valuenow", String(value));
  }

  return (
    <hr
      ref={grip}
      tabIndex={0}
      hidden={folded}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={limit}
      aria-valuenow={width}
      className="sidebar-grip"
      aria-label={t("width")}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: event.clientX, width, next: width };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || !event.currentTarget.hasPointerCapture(event.pointerId))
          return;
        const next = clamp(start.width + event.clientX - start.start);
        if (next === start.next) return;
        start.next = next;
        start.frame ??= requestAnimationFrame(() => {
          start.frame = undefined;
          preview(start.next);
        });
      }}
      onLostPointerCapture={() => {
        const start = drag.current;
        if (!start) return;
        drag.current = null;
        if (start.frame !== undefined) cancelAnimationFrame(start.frame);
        const next = clamp(start.next);
        preview(next);
        if (start.width !== next) resize(next);
      }}
      onDoubleClick={() => resize()}
      onKeyDown={(event) => {
        switch (event.key) {
          case "Enter":
            resize();
            break;
          case "ArrowLeft":
            resize(width - 16);
            break;
          case "ArrowRight":
            resize(width + 16);
            break;
          case "Home":
            resize(minimum);
            break;
          case "End":
            resize(limit);
            break;
          default:
            return;
        }
        event.preventDefault();
      }}
    />
  );
});
