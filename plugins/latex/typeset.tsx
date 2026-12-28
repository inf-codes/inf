import "katex/dist/katex.min.css";
import "./style.css";
import { useTranslation } from "@inf.codes/i18n";
import { render } from "katex";
import css from "katex/dist/katex.min.css?inline";
import { memo, useCallback, useState } from "react";
import notices from "./THIRD_PARTY_NOTICES.md?raw";
import { canonical } from "./tex";

interface Props {
  body: string;
  source: string;
  display: boolean;
  tex: string;
}

// Keep visual and MathML text out of browser selections. A single shared
// stylesheet handles the entire chat, including long streamed replies.
const styles = `/*! ${notices} */\n${css}\n.katex-display{margin:0}.katex{font-size:inherit}`;
let sheet: CSSStyleSheet | undefined;

function mount(host: HTMLElement, math: HTMLElement) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  if ("adoptedStyleSheets" in ShadowRoot.prototype) {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(styles);
    }
    root.adoptedStyleSheets = [sheet];
    root.replaceChildren(math);
  } else {
    const style = document.createElement("style");
    style.textContent = styles;
    root.replaceChildren(style, math);
  }
}

export default memo(function Typeset({ body, display, source, tex }: Props) {
  const { t } = useTranslation("latex");
  const [failed, setFailed] = useState(false);
  const draw = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node) return;
      try {
        const math = document.createElement("span");
        render(tex, math, {
          displayMode: display,
          output: "htmlAndMathml",
          throwOnError: true,
          trust: false,
          strict: "ignore",
          maxExpand: 300,
          maxSize: 16,
        });
        mount(node, math);
      } catch {
        setFailed(true);
      }
    },
    [display, tex],
  );

  if (failed) return source;
  return (
    <span
      className={display ? "inf-latex inf-latex-display" : "inf-latex"}
      dir="ltr"
    >
      <span className="inf-latex-content">
        <span className="inf-latex-visual" ref={draw} />
        <button
          type="button"
          className="inf-latex-source"
          aria-label={t("select")}
          onClick={({ currentTarget }) => {
            const selection = document.getSelection();
            if (
              selection &&
              (selection.isCollapsed ||
                !selection.containsNode(currentTarget, true))
            )
              selection.selectAllChildren(currentTarget);
          }}
        >
          {canonical(body, display)}
        </button>
      </span>
    </span>
  );
});
