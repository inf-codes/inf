import { useRowKeys } from "@inf.codes/ui/hooks/use-row-keys";
import {
  type ReadingPosition,
  useVirtualRows,
} from "@inf.codes/ui/hooks/use-virtual-rows";
import {
  memo,
  type ReactNode,
  type RefCallback,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

type RowProps = {
  ref?: RefCallback<HTMLElement>;
  "data-virtual-row"?: number;
  "aria-posinset"?: number;
  "aria-setsize"?: number;
  style?: { marginTop: number };
};

interface Props<K extends string, T extends Record<K, string>> {
  enabled?: boolean;
  loading?: boolean;
  items: readonly T[];
  id: K;
  label: (item: T) => string | undefined;
  selected?: string;
  estimate: number;
  children: (item: T, props: RowProps) => ReactNode;
}

export const menuWindowThreshold = 40;

// Base UI knows only the mounted labels. Search the complete list, including
// when a focused, closed select changes value by typing a prefix.
export function useMenuTypeahead() {
  const search = useRef({ text: "", time: 0, start: 0 });
  const reset = useCallback(() => {
    search.current.text = "";
  }, []);

  function typeahead(
    event: KeyboardEvent,
    current: number,
    count: number,
    label: (index: number) => string | undefined,
  ) {
    if (
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.key.length !== 1
    )
      return;
    const state = search.current;
    const now = performance.now();
    const prefix = now - state.time < 750 ? state.text : "";
    if (!prefix && event.key === " ") return;
    const key = event.key.toLowerCase();
    if (!prefix) state.start = current + 1;
    state.time = now;
    state.text = prefix + key;

    function find() {
      for (let step = 0; step < count; step++) {
        const index = (state.start + step) % count;
        if (label(index)?.toLowerCase().startsWith(state.text)) return index;
      }
      return -1;
    }
    let index = find();
    if (index < 0 && prefix === key) {
      state.text = key;
      state.start = current + 1;
      index = find();
    }
    if (index < 0) state.text = "";
    return index;
  }
  return { typeahead, reset };
}

export function MenuRows<K extends string, T extends Record<K, string>>(
  props: Props<K, T>,
) {
  if (props.enabled === false || props.items.length <= menuWindowThreshold)
    return props.items.map((item) => props.children(item, {}));
  return <LongMenuRows {...props} />;
}

// Keep overlapping options stable when the shared window advances. Base UI
// still updates a row's selection and highlight through context.
function Option<T>({
  item,
  render,
  measure,
  index,
  size,
  before,
}: {
  item: T;
  render: (item: T, props: RowProps) => ReactNode;
  measure: RefCallback<HTMLElement>;
  index: number;
  size: number;
  before: number;
}) {
  return render(item, {
    ref: measure,
    "data-virtual-row": index,
    "aria-posinset": index + 1,
    "aria-setsize": size,
    style: { marginTop: before },
  });
}
const MenuOption = memo(Option) as typeof Option;

function LongMenuRows<K extends string, T extends Record<K, string>>({
  items,
  id,
  label,
  estimate,
  selected,
  loading,
  children,
}: Props<K, T>) {
  // A select's empty string is a valid value. Keep its row distinct from
  // the virtualizer's missing anchor.
  const keys = useRowKeys(items, id, ":");
  const viewport = useRef<HTMLElement>(null);
  const { typeahead, reset } = useMenuTypeahead();
  const height = useMemo(
    () =>
      typeof matchMedia !== "undefined" &&
      matchMedia("(pointer: coarse)").matches
        ? Math.max(40, estimate)
        : estimate,
    [estimate],
  );
  // Start at the top. If the user reaches the end while details are loading,
  // keep it in view when the response changes both row content and estimates.
  const [position] = useState<ReadingPosition>({});
  const window = useVirtualRows({
    keys,
    viewport,
    position,
    follow: loading,
    estimate: height,
    pin: selected === undefined ? keys.at(-1) : `:${selected}`,
  });
  const { root } = window;
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      root.current = element;
      viewport.current = element?.closest("[data-menu-highlights]") ?? null;
    },
    [root],
  );

  // Preserve Base UI's menu wrapping, select boundaries and trailing actions
  // (e.g. retry and add). Base UI still handles selection, Escape and focus return.
  const navigate = useEffectEvent((event: KeyboardEvent) => {
    const box = viewport.current;
    const target = event.target;
    if (
      !box ||
      !(target instanceof HTMLElement) ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const loop = box.getAttribute("role") === "menu";
    const actions = Array.from(
      box.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([data-virtual-row])',
      ),
    );
    const count = items.length + actions.length;
    const action = actions.indexOf(target);
    const current =
      action < 0
        ? Number(target.dataset.virtualRow ?? -1)
        : items.length + action;
    let index: number | undefined;
    if (event.key === "Home") index = 0;
    else if (event.key === "End") index = count - 1;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next =
        event.key === "ArrowDown"
          ? current + 1
          : current < 0
            ? count - 1
            : current - 1;
      index = loop
        ? (next + count) % count
        : Math.max(0, Math.min(next, count - 1));
    } else {
      index = typeahead(event, current, count, (i) =>
        i < items.length
          ? label(items[i])
          : (actions[i - items.length].textContent ?? undefined),
      );
    }
    if (index === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (index < 0) return;
    const targetIndex = index;
    const lookup = () =>
      targetIndex >= items.length
        ? actions[targetIndex - items.length]
        : root.current?.querySelector<HTMLElement>(
            `[data-virtual-row="${targetIndex}"]`,
          );
    let row = lookup();
    // Let Base UI finish registering the destination before it receives focus.
    // A selected row can already be mounted on the other side of a large gap.
    if (
      !row ||
      row.offsetTop + row.offsetHeight < box.scrollTop ||
      row.offsetTop > box.scrollTop + box.clientHeight
    ) {
      flushSync(() => window.scrollTo(Math.min(targetIndex, items.length - 1)));
      row = lookup();
    }
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  });

  useLayoutEffect(() => {
    const box =
      viewport.current?.closest<HTMLElement>("[data-slot=select-content]") ??
      viewport.current;
    if (!box) return;
    // A popup can stay mounted after dismissal. Keep the prefix when
    // virtual rows move focus inside the same menu or are replaced.
    const enter = (event: FocusEvent) => {
      if (
        event.relatedTarget instanceof Node &&
        !box.contains(event.relatedTarget)
      )
        reset();
    };
    // Let MenuHighlights switch out of pointer mode in its capture listener.
    box.addEventListener("keydown", navigate);
    box.addEventListener("focusin", enter);
    return () => {
      box.removeEventListener("keydown", navigate);
      box.removeEventListener("focusin", enter);
    };
  }, [reset]);

  const { rows, after } = window.slice();
  return (
    <div ref={attach} className="flow-root" style={{ paddingBottom: after }}>
      {rows.map(({ index, before }) => (
        <MenuOption
          key={keys[index]}
          item={items[index]}
          render={children}
          measure={window.measure}
          index={index}
          size={keys.length}
          before={before}
        />
      ))}
    </div>
  );
}
