import { useTranslation } from "@inf.codes/i18n";
import { useLayoutEffect, useRef } from "react";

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

export function SidebarResize({ rightPanel }: { rightPanel: boolean }) {
  const { t } = useTranslation("workbench");
  const grip = useRef<HTMLInputElement>(null);
  const drag = useRef<{ start: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const input = grip.current;
    const sidebar = input?.parentElement;
    const panels = sidebar?.parentElement;
    const workbench = panels?.closest<HTMLElement>(".workbench");
    if (!input || !sidebar || !panels || !workbench) return;

    const measure = () => {
      const root = document.documentElement;
      const folded =
        !!root.dataset.verticalBar &&
        !!root.style.getPropertyValue("--bar-division");
      input.hidden = folded;
      // Leave space for the editor and, when open, the right panel.
      input.max = String(
        Math.max(
          minimum,
          Math.min(maximum, panels.clientWidth - (rightPanel ? 650 : 360)),
        ),
      );
      const width = savedWidth();
      if (folded || width === undefined)
        workbench.style.removeProperty("--list");
      else
        workbench.style.setProperty(
          "--list",
          `${Math.min(width, Number(input.max))}px`,
        );
      input.value = String(sidebar.offsetWidth);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panels);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      workbench.style.removeProperty("--list");
    };
  }, [rightPanel]);

  function resize(input: HTMLInputElement, width?: number) {
    const workbench = input.closest<HTMLElement>(".workbench");
    if (!workbench || input.hidden) return;
    if (width === undefined) {
      workbench.style.removeProperty("--list");
      input.value = String(input.parentElement?.offsetWidth);
      save();
      return;
    }
    input.value = String(Math.round(width));
    workbench.style.setProperty("--list", `${input.valueAsNumber}px`);
    if (!drag.current) save(input.valueAsNumber);
  }

  return (
    <input
      ref={grip}
      type="range"
      min={minimum}
      max={maximum}
      className="sidebar-grip"
      aria-label={t("width")}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        const input = event.currentTarget;
        input.setPointerCapture(event.pointerId);
        drag.current = { start: event.clientX, width: input.valueAsNumber };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || !event.currentTarget.hasPointerCapture(event.pointerId))
          return;
        resize(event.currentTarget, start.width + event.clientX - start.start);
      }}
      onLostPointerCapture={(event) => {
        const start = drag.current;
        drag.current = null;
        if (start && start.width !== event.currentTarget.valueAsNumber)
          save(event.currentTarget.valueAsNumber);
      }}
      onDoubleClick={(event) => resize(event.currentTarget)}
      onKeyDown={(event) => {
        const input = event.currentTarget;
        if (event.key === "Enter") {
          event.preventDefault();
          resize(input);
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          resize(
            input,
            input.valueAsNumber + (event.key === "ArrowLeft" ? -16 : 16),
          );
        }
      }}
      onChange={(event) =>
        resize(event.currentTarget, event.currentTarget.valueAsNumber)
      }
    />
  );
}
