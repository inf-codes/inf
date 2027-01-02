import collapse from "@iconify-icons/ph/arrows-in-simple";
import expand from "@iconify-icons/ph/arrows-out-simple";
import plug from "@iconify-icons/ph/plug";
import { Button } from "@inf.codes/ui/components/button";
import { ChevronDown, ChevronUp, X } from "@inf.codes/ui/components/icons";
import {
  Icon,
  pluginIcon,
  type Selection,
  Slot,
  useI18n,
  useSlotCatalog,
  useViews,
} from "@inf.codes/ui-runtime";
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Divider, usePanelSize } from "./sidebar";

const rightSlot = "workbench.right/v1";
const bottomSlot = "workbench.panel.bottom/v1";

type PanelState = { id: string; expanded?: boolean; closed?: boolean };
type Attach = NonNullable<NonNullable<Selection["rightPanel"]>["attach"]>;
type Tab = Omit<Parameters<Attach>[0], "closeLabel">;

function usePanel(
  tabs: Tab[],
  key: string,
  visible: boolean,
  onOpen: () => void,
) {
  const [history, update] = useState(() => new Map<string, PanelState>());
  const owns = (id: string) => tabs.some((tab) => tab.id === id);
  const saved = history.get(key);
  const last = saved && owns(saved.id) ? saved : undefined;
  const active = visible && !last?.closed ? last?.id : undefined;

  function set(next: PanelState) {
    update((previous) => {
      const result = new Map(previous);
      result.delete(key);
      result.set(key, next);
      if (result.size > 128) result.delete(result.keys().next().value ?? "");
      return result;
    });
  }
  function show(id?: string) {
    if (id && owns(id)) {
      onOpen();
      set({ id, expanded: active ? last?.expanded : false });
    } else if (!id && last) set({ id: last.id, closed: true });
  }
  const expanded = !!active && !!last?.expanded;
  return {
    active,
    tabs,
    expanded,
    show,
    toggle: () => show(active ? undefined : (last?.id ?? tabs[0]?.id)),
    expand: () => active && set({ id: active, expanded: !expanded }),
    focus: useRef(false),
  };
}

export function usePanels(key: string, visible: boolean, onOpen: () => void) {
  const { t: tr } = useI18n("ui");
  const catalog = useSlotCatalog();
  const views = useViews();
  // Resizing and streaming messages update Workbench frequently. Rebuild tab
  // metadata only when the slot catalog or language changes.
  const layout = useMemo(() => {
    const entries = new Map(views?.list().map((entry) => [entry.id, entry]));
    const owners = (name: string) =>
      catalog.find((item) => item.name === name)?.owners ?? [];
    const tabs = (slot: string) =>
      owners(slot).map((id) => {
        const view = entries.get(id);
        return {
          id,
          name: tr(view?.name || id),
          icon: pluginIcon?.(view?.icon) ?? plug,
        };
      });
    const right = tabs(rightSlot);
    const tools = owners("workbench.tools/v1");
    return {
      right,
      bottom: tabs(bottomSlot),
      shortcuts: right.filter(({ id }) => !tools.includes(id)),
    };
  }, [catalog, views, tr]);
  const [widgets, setWidgets] = useState<Parameters<Attach>[0][]>([]);
  const [mount, setMount] = useState<HTMLDivElement | null>(null);
  const attach = useCallback<Attach>((tab) => {
    setWidgets((items) => [...items.filter((item) => item.id !== tab.id), tab]);
    return () => setWidgets((items) => items.filter((item) => item !== tab));
  }, []);
  const extra = widgets.filter(
    (tab) => !layout.right.some(({ id }) => id === tab.id),
  );
  const right = usePanel([...layout.right, ...extra], key, visible, onOpen);
  const widget = extra.find((item) => item.id === right.active);
  const bottom = usePanel(layout.bottom, key, visible, onOpen);
  return {
    right: {
      ...right,
      widget,
      setMount,
      attach,
      render(id: string, content: ReactNode) {
        return widget?.id === id && mount?.dataset.panelWidget === id
          ? createPortal(content, mount)
          : null;
      },
    },
    bottom,
    shortcuts: layout.shortcuts,
  };
}

type Panel = ReturnType<typeof usePanel>;
export type RightPane = ReturnType<typeof usePanels>["right"];

export function PanelTabs({
  panel,
  side,
  closeLabel,
  compact = false,
}: {
  panel: Panel;
  side: "right" | "bottom";
  closeLabel: string;
  compact?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const list = useRef<HTMLDivElement>(null);
  const { active, tabs, expanded, focus } = panel;
  const bottom = side === "bottom";
  const expandLabel = expanded
    ? tr("Restore panel size")
    : tr("Maximize panel");
  // Switching owners can replace the whole tab strip, including its focused
  // button. Only move focus after an explicit keyboard or pointer selection.
  useLayoutEffect(() => {
    const tab = list.current?.querySelector<HTMLButtonElement>(
      '[aria-selected="true"]',
    );
    if (!tab) return;
    if (focus.current) {
      focus.current = false;
      tab.focus({ preventScroll: true });
    }
    tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, focus]);
  function select(id: string) {
    if (id === active) return;
    focus.current = true;
    panel.show(id);
  }
  return (
    <div className="workspace-tabbar">
      <div
        role="tablist"
        ref={list}
        aria-label={bottom ? tr("Bottom panel") : tr("Right panel")}
        onKeyDown={(event) => {
          const index = tabs.findIndex((tab) => tab.id === active);
          if (index < 0) return;
          const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
          const step = rtl ? -1 : 1;
          let next: number;
          if (event.key === "ArrowRight") next = index + step;
          else if (event.key === "ArrowLeft") next = index - step;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = tabs.length - 1;
          else return;
          event.preventDefault();
          event.stopPropagation();
          select(tabs[(next + tabs.length) % tabs.length].id);
        }}
      >
        {tabs.map(({ id, name, icon }) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={active === id}
            title={name}
            tabIndex={active === id ? 0 : -1}
            onClick={() => select(id)}
          >
            <Icon glyph={icon} size={14} />
            <span>{name}</span>
          </button>
        ))}
      </div>
      {!compact && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expandLabel}
          title={expandLabel}
          aria-pressed={expanded}
          onClick={panel.expand}
        >
          {bottom ? (
            expanded ? (
              <ChevronDown />
            ) : (
              <ChevronUp />
            )
          ) : (
            <Icon glyph={expanded ? collapse : expand} size={14} />
          )}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={() => panel.show()}
      >
        <X />
      </Button>
    </div>
  );
}

export function BottomPanel({
  panel,
  context,
  available,
}: {
  panel: Panel;
  context: Selection;
  available: number;
}) {
  const { t: tr } = useI18n("ui");
  const target = usePanelSize("bottom");
  // Register the empty slot for the inspector without reserving any space.
  if (!panel.active)
    return panel.tabs.length ? null : (
      <Slot name={bottomSlot} context={context} />
    );
  // Always keep the close button reachable, even above a software keyboard.
  const min = 108;
  const max = Math.max(min, available - 260);
  const height = panel.expanded
    ? available
    : Math.min(
        max,
        Math.max(min, target.custom ?? Math.round(available * 0.257)),
      );
  return (
    <section
      className="workspace-bottom"
      aria-label={tr("Bottom panel")}
      style={{ height }}
    >
      {!panel.expanded && max > min && (
        <Divider
          side="bottom"
          size={height}
          min={min}
          max={max}
          target={target}
        />
      )}
      <PanelTabs
        side="bottom"
        panel={panel}
        closeLabel={tr("Close bottom panel")}
      />
      <div
        role="tabpanel"
        aria-label={panel.tabs.find((tab) => tab.id === panel.active)?.name}
        className="workspace-panel-content"
      >
        <Slot name={bottomSlot} owner={panel.active} context={context} />
      </div>
    </section>
  );
}
