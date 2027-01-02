import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowDown,
  ArrowUp,
  Ellipsis,
  Eye,
  EyeOff,
  LockKeyhole,
  RotateCcw,
} from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import { useI18n } from "@inf.codes/ui-runtime";
import {
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

interface Preferences {
  order: string[];
  hidden: string[];
}
interface Tool {
  id: string;
  label: string;
  button: HTMLButtonElement;
}
const storage = "inf.workbench.rail.v1";
const defaults: Preferences = { order: [], hidden: [] };

function saved(raw?: string): Preferences {
  try {
    const data = JSON.parse(raw ?? localStorage.getItem(storage) ?? "null");
    const keys = (value: unknown) =>
      Array.isArray(value)
        ? value.filter((key) => typeof key === "string")
        : [];
    return { order: keys(data?.order), hidden: keys(data?.hidden) };
  } catch {
    return defaults;
  }
}

// Slot contributions mount independently. Keep the actual launchers mounted,
// including their dialogs and keyboard shortcuts, even when visually hidden.
function useTools() {
  const rail = useRef<HTMLElement>(null);
  const [tools, setTools] = useState<Tool[]>([]);
  useLayoutEffect(() => {
    const bar = rail.current;
    if (!bar) return;
    const scan = () => {
      const items: Tool[] = [];
      for (const button of bar.querySelectorAll<HTMLButtonElement>("button")) {
        const owner = button.dataset.infView;
        if (button.hasAttribute("data-customize") || owner === "inf.settings")
          continue;
        const label =
          button.ariaLabel || button.title || button.textContent?.trim();
        if (!label) continue;
        const key = button.dataset.railKey || owner || label;
        const id = items.some((item) => item.id === key)
          ? `${key}/${label}`
          : key;
        items.push({ id, label, button });
      }
      setTools((prev) =>
        prev.length === items.length &&
        prev.every(
          (tool, i) =>
            tool.button === items[i].button &&
            tool.id === items[i].id &&
            tool.label === items[i].label,
        )
          ? prev
          : items,
      );
    };
    const observer = new MutationObserver(scan);
    observer.observe(bar, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-rail-key", "data-inf-view", "aria-label"],
    });
    scan();
    return () => observer.disconnect();
  }, []);
  return { rail, tools };
}

interface Drag {
  from: Tool;
  to?: Tool;
  pointer: number;
  x: number;
  y: number;
}

export function ToolRail({
  children,
  desktop,
}: {
  children: ReactNode;
  desktop: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { rail, tools } = useTools();
  const [prefs, setPrefs] = useState(saved);
  useLayoutEffect(
    () => onPreference(storage, (value) => setPrefs(saved(value))),
    [],
  );
  const [open, setOpen] = useState(false);
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);

  // Retain the positions of disabled plugins when rearranging other tools.
  const initial = desktop
    ? [...tools].sort(
        (a, b) =>
          Number(a.button.dataset.railGroup === "bottom") -
          Number(b.button.dataset.railGroup === "bottom"),
      )
    : tools;
  const order = Array.from(
    new Set([...prefs.order, ...initial.map((tool) => tool.id)]),
  );
  const sorted = [...tools].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
  );
  const visible = sorted.filter(
    ({ id }) => id === "inf.workbench" || !prefs.hidden.includes(id),
  );
  useLayoutEffect(() => {
    for (const [index, tool] of sorted.entries()) {
      const { button } = tool;
      button.dataset.railItem = "";
      button.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
      button.toggleAttribute("data-rail-hidden", !visible.includes(tool));
      button.toggleAttribute("data-rail-first", tool === visible[0]);
      button.toggleAttribute(
        "data-rail-bottom",
        desktop &&
          button.dataset.railGroup === "bottom" &&
          tool === visible.at(-1),
      );
      // Keep customization, update notices and Settings at the end.
      button.style.order = String(index - sorted.length - 1);
    }
  }, [sorted, visible]);

  function save(next: Preferences) {
    savePreference(storage, JSON.stringify(next));
  }
  function move(from: Tool, to?: Tool) {
    if (!to || from.id === to.id || !order.includes(from.id)) return;
    const next = order.filter((id) => id !== from.id);
    next.splice(order.indexOf(to.id), 0, from.id);
    save({ ...prefs, order: next });
  }
  function target(event: { target: EventTarget }) {
    return tools.find(({ button }) => button.contains(event.target as Node));
  }
  function cancel() {
    const current = drag.current;
    if (!current) return;
    current.from.button.removeAttribute("data-rail-drag");
    current.to?.button.removeAttribute("data-rail-drop");
    drag.current = null;
  }
  function dragging(event: PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    const { clientX: x, clientY: y, currentTarget: bar } = event;
    if (!moved.current && Math.hypot(x - current.x, y - current.y) < 6) return;
    moved.current = true;
    current.from.button.dataset.railDrag = "";
    current.to?.button.removeAttribute("data-rail-drop");
    const horizontal = getComputedStyle(bar).flexDirection === "row";
    current.to = visible.find(({ button }) => {
      const rect = button.getBoundingClientRect();
      return (
        x >= rect.left - 4 &&
        x <= rect.right + 4 &&
        y >= rect.top - 4 &&
        y <= rect.bottom + 4
      );
    });
    if (current.to && current.to !== current.from) {
      const before =
        visible.indexOf(current.to) < visible.indexOf(current.from);
      current.to.button.dataset.railDrop = horizontal
        ? before
          ? "left"
          : "right"
        : before
          ? "top"
          : "bottom";
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <nav
        ref={rail}
        aria-label={tr("Tools")}
        className="workspace-rail"
        onContextMenu={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;
          event.preventDefault();
          cancel();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && drag.current) {
            event.preventDefault();
            cancel();
            return;
          }
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            setOpen(true);
            return;
          }
          const tool = target(event);
          if (
            !tool ||
            !event.altKey ||
            !["ArrowUp", "ArrowDown"].includes(event.key)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          move(
            tool,
            visible[visible.indexOf(tool) + (event.key === "ArrowUp" ? -1 : 1)],
          );
          requestAnimationFrame(() =>
            tool.button.scrollIntoView({ block: "nearest", inline: "nearest" }),
          );
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || event.ctrlKey) return;
          moved.current = false;
          const from = target(event);
          if (!from) return;
          from.button.setPointerCapture(event.pointerId);
          drag.current = {
            from,
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
          };
        }}
        onPointerMove={dragging}
        onPointerUp={(event) => {
          if (drag.current?.pointer !== event.pointerId) return;
          const { from, to } = drag.current;
          cancel();
          if (moved.current) move(from, to);
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onClickCapture={(event) => {
          if (moved.current && event.detail) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {children}
        <PopoverTrigger
          render={
            <Button
              data-customize=""
              aria-label={tr("Customize sidebar")}
              title={tr("Customize sidebar")}
              variant="ghost"
              size="icon"
              className="size-11 rounded-xl text-muted-foreground md:mt-auto md:size-9 md:rounded-lg"
            />
          }
        >
          <Ellipsis className="size-5" />
        </PopoverTrigger>
      </nav>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="max-h-[min(90dvh,var(--available-height))] max-w-[calc(100vw-1rem)] gap-1 overflow-y-auto"
      >
        <PopoverHeader className="gap-1 px-2 py-1.5">
          <PopoverTitle>{tr("Customize sidebar")}</PopoverTitle>
          <PopoverDescription className="text-xs">
            {tr(
              "Drag shortcuts on the bar or press Alt + ↑ / ↓ to reorder them.",
            )}
          </PopoverDescription>
        </PopoverHeader>
        {sorted.map((tool, i) => {
          const { label, id } = tool;
          const shown = visible.includes(tool);
          const locked = id === "inf.workbench";
          const Icon = locked ? LockKeyhole : shown ? Eye : EyeOff;
          return (
            <div key={id} className="flex items-center gap-1">
              <Button
                variant="ghost"
                className="h-10 min-w-0 flex-1 justify-start gap-2 px-2 disabled:opacity-100 md:h-8"
                disabled={locked}
                aria-label={
                  locked
                    ? tr("{label} is always visible", { label })
                    : tr(shown ? "Hide {label}" : "Show {label}", { label })
                }
                onClick={() =>
                  save({
                    ...prefs,
                    hidden: shown
                      ? [...prefs.hidden, id]
                      : prefs.hidden.filter((key) => key !== id),
                  })
                }
              >
                <Icon
                  className={
                    shown && !locked ? "text-brand" : "text-muted-foreground"
                  }
                />
                <span
                  className={
                    shown ? "truncate" : "truncate text-muted-foreground"
                  }
                >
                  {label}
                </span>
              </Button>
              <Button
                aria-label={tr("Move {label} up", { label })}
                size="icon"
                className="size-10 text-muted-foreground md:size-8"
                variant="ghost"
                disabled={!i}
                onClick={() => move(tool, sorted[i - 1])}
              >
                <ArrowUp />
              </Button>
              <Button
                aria-label={tr("Move {label} down", { label })}
                size="icon"
                className="size-10 text-muted-foreground md:size-8"
                variant="ghost"
                disabled={i === sorted.length - 1}
                onClick={() => move(tool, sorted[i + 1])}
              >
                <ArrowDown />
              </Button>
            </div>
          );
        })}
        <div className="mt-1 border-t border-border pt-1.5">
          <Button
            variant="ghost"
            className="h-10 w-full justify-start gap-2 px-2 text-muted-foreground md:h-8"
            onClick={() => save(defaults)}
          >
            <RotateCcw /> {tr("Restore defaults")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
