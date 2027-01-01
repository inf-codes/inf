import components from "fumadocs-ui/mdx";
import {
  Children,
  type ComponentProps,
  cloneElement,
  isValidElement,
  type ReactNode,
} from "react";

// Preserve the table and its headers for assistive technology. On small
// screens, repeat column names alongside stacked cells in multi-column rows.
function elements(children: ReactNode) {
  return Children.toArray(children).filter(
    isValidElement<{ children?: ReactNode }>,
  );
}

export function GuideTable({ children, ...props }: ComponentProps<"table">) {
  const [head, body] = elements(children);
  const header = elements(head?.props.children)[0];
  const labels = elements(header?.props.children).map(
    (cell) => cell.props.children,
  );
  if (!head || !body || labels.length < 3) {
    return <components.table {...props}>{children}</components.table>;
  }
  const rows = elements(body.props.children).map((row) =>
    cloneElement(
      row,
      {},
      elements(row.props.children).map((cell, index) =>
        index === 0
          ? cell
          : cloneElement(
              cell,
              {},
              <>
                <span className="column-name" aria-hidden="true">
                  {labels[index]}
                </span>
                {cell.props.children}
              </>,
            ),
      ),
    ),
  );
  return (
    <components.table {...props}>
      {head}
      {cloneElement(body, {}, rows)}
    </components.table>
  );
}
