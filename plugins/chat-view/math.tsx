import { inlineMarkdown } from "@inf.codes/ui/lib/inline-markdown";
import { render } from "katex";
import { memo, useCallback, useState } from "react";
import { formulas } from "./math-source";
import { canonical, prepare } from "./tex";

export const Equation = memo(function Equation({
  source,
  body,
  display,
}: {
  source: string;
  body: string;
  display: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const tex = prepare(body);
  const draw = useCallback(
    (element: HTMLSpanElement | null) => {
      if (!element || !tex) return;
      try {
        render(tex, element, {
          displayMode: display,
          output: "mathml",
          throwOnError: true,
          trust: false,
          strict: "ignore",
          maxExpand: 300,
          maxSize: 16,
        });
      } catch {
        setFailed(true);
      }
    },
    [display, tex],
  );
  if (!tex || failed)
    return <span className="whitespace-pre-wrap">{source}</span>;
  return (
    <span
      dir="ltr"
      data-formula={display ? "display" : "inline"}
      className={
        display
          ? "my-2 block max-w-full overflow-x-auto py-1 text-center"
          : "inline-block max-w-full overflow-x-auto align-middle"
      }
    >
      <span ref={draw} title={canonical(body, display)} />
    </span>
  );
});

export function equations(text: string) {
  if (!/[\\$([_]/.test(text)) return;
  return inlineMarkdown(
    text,
    formulas(text).map(({ start, end, body, display }) => ({
      start,
      end,
      content: (
        <Equation
          key={body}
          source={text.slice(start, end)}
          body={body}
          display={display}
        />
      ),
    })),
  );
}
