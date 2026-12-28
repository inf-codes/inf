import { useRowKeys } from "@inf.codes/ui/hooks/use-row-keys";
import { useVirtualRows } from "@inf.codes/ui/hooks/use-virtual-rows";
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

type Props<T> = {
  items: readonly T[];
  estimate: number;
  pin?: string;
  className?: string;
  rowClassName?: string;
  children: (item: T) => ReactNode;
};

// Scrolling shifts the window without changing the controls in overlapping rows.
function Contents<T>({
  item,
  render,
}: {
  item: T;
  render: Props<T>["children"];
}) {
  return render(item);
}
const Actions = memo(Contents) as typeof Contents;

// Rows with ordinary buttons use Tab order, unlike menus with roving focus.
// Use the surrounding settings page or popover as the sole scroll container.
export function ActionList<T extends { id: string }>(props: Props<T>) {
  const { items, className, rowClassName, children } = props;
  if (items.length > 40) return <LongActionList {...props} />;
  return (
    <ul className={className}>
      {items.map((item) => (
        <li key={item.id} className={rowClassName}>
          {children(item)}
        </li>
      ))}
    </ul>
  );
}

function LongActionList<T extends { id: string }>({
  items,
  estimate,
  pin,
  className,
  rowClassName,
  children,
}: Props<T>) {
  const keys = useRowKeys(items, "id");
  const list = useRef<HTMLUListElement>(null);
  const viewport = useRef<HTMLElement>(null);
  const [fromEnd, setFromEnd] = useState(false);
  useLayoutEffect(() => {
    const node = list.current;
    const box = node?.closest<HTMLElement>("[data-list-viewport]");
    if (!node || !box) return;
    viewport.current = box;
    // Tab enters at the first button and Shift+Tab at the last, even if a
    // wheel or touch gesture has moved that edge out of the visible window.
    const enter = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Node && !node.contains(target))
        setFromEnd(
          !!(
            node.compareDocumentPosition(target) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
        );
    };
    box.addEventListener("focusin", enter);
    return () => box.removeEventListener("focusin", enter);
  }, []);
  const window = useVirtualRows({
    keys,
    viewport,
    estimate,
    pin: pin ?? (fromEnd ? keys.at(-1) : keys[0]),
  });
  const { rows, after } = window.slice();

  // A focused row can be pinned far from the visible range after a wheel
  // scroll. Tab must still reach its logical neighbour, not skip the gap.
  const buttons = "button:not(:disabled)";
  function tab(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key !== "Tab" || !(event.target instanceof HTMLElement)) return;
    const row = event.target.closest<HTMLElement>("[data-virtual-row]");
    if (!row) return;
    const reverse = event.shiftKey;
    const index = Number(row.dataset.virtualRow) + (reverse ? -1 : 1);
    if (
      index < 0 ||
      index >= items.length ||
      rows.some((r) => r.index === index)
    )
      return;
    const controls = row.querySelectorAll(buttons);
    if (event.target !== controls[reverse ? 0 : controls.length - 1]) return;
    event.preventDefault();
    flushSync(() => window.scrollTo(index));
    const adjacent = list.current?.querySelectorAll<HTMLButtonElement>(
      `[data-virtual-row="${index}"] ${buttons}`,
    );
    if (adjacent?.length) adjacent[reverse ? adjacent.length - 1 : 0].focus();
  }

  return (
    <div ref={window.root} className="flow-root">
      <ul
        ref={list}
        className={className}
        style={{ paddingBottom: after }}
        onKeyDownCapture={tab}
      >
        {rows.map(({ index, before }) => (
          <li
            key={keys[index]}
            ref={window.measure}
            data-virtual-row={index}
            aria-posinset={index + 1}
            aria-setsize={keys.length}
            className={rowClassName}
            style={{ marginTop: before }}
          >
            <Actions item={items[index]} render={children} />
          </li>
        ))}
      </ul>
    </div>
  );
}
