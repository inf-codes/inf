import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Keyboard,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import type { Terminal } from "@xterm/xterm";
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { decode, type Size, writer } from "./model";

// When restoring history, suppress queries from programs that already got
// their answers. Keep actual keystrokes, pastes and interrupt keys live.
function guardReplies(term: Terminal, restoring: () => boolean) {
  const suppress = () =>
    restoring() || document.activeElement !== term.textarea;
  for (const id of [
    { final: "c" },
    { prefix: ">", final: "c" },
    { final: "n" },
    { prefix: "?", final: "n" },
    { intermediates: "$", final: "p" },
    { prefix: "?", intermediates: "$", final: "p" },
    { final: "t" },
  ])
    term.parser.registerCsiHandler(id, suppress);
  term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, suppress);
  for (const code of [4, 10, 11, 12])
    term.parser.registerOscHandler(
      code,
      (data) => data.includes("?") && suppress(),
    );
  term.parser.registerOscHandler(52, () => true);
}

function colors() {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(name).trim();
  return {
    background: color("--background"),
    foreground: color("--foreground"),
    cursor: color("--foreground"),
    cursorAccent: color("--background"),
    selectionBackground: color("--accent"),
  };
}

type Props = {
  dispatch: Dispatch;
  node: string;
  id: string;
  exited: boolean;
};

const keys = [
  ["Esc", "\x1b"],
  ["Tab", "\t"],
  ["Ctrl C", "\x03"],
  ["Ctrl D", "\x04"],
  ["left", "\x1b[D", ArrowLeft],
  ["up", "\x1b[A", ArrowUp],
  ["down", "\x1b[B", ArrowDown],
  ["right", "\x1b[C", ArrowRight],
] as const;

export const Screen = memo(function Screen({
  dispatch,
  node,
  id,
  exited,
}: Props) {
  const { t } = useTranslation("terminal");
  const box = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const [failure, setFailure] = useState<
    "streamError" | "large" | "uncertain" | null
  >(null);
  const [truncated, setTruncated] = useState(false);
  const computer = useComputers();
  const label = t("input", { node: computer(node).fullName });
  // Renaming a machine must not detach the PTY or replay the scrollback.
  const updateLabel = useEffectEvent(() => {
    terminal.current?.textarea?.setAttribute("aria-label", label);
  });
  useEffect(() => {
    terminal.current?.textarea?.setAttribute("aria-label", label);
  }, [label]);

  useEffect(() => {
    const element = box.current;
    if (!element || failure) return;
    let disposed = false;
    let release = () => {};
    const out = writer(dispatch, node, id, (reason) => {
      if (!disposed) setFailure(reason === "too_large" ? "large" : "uncertain");
    });

    async function attach(element: HTMLDivElement) {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed) return;
      const term = new Terminal({
        theme: colors(),
        scrollback: 3000,
        fontFamily: '"SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
        fontSize: element.clientWidth < 500 ? 12 : 13,
        lineHeight: 1.22,
        cursorBlink: true,
        cursorStyle: "bar",
        disableStdin: exited,
        // A terminal escape sequence must never navigate the app or access the clipboard.
        linkHandler: { activate: () => {} },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(element);
      terminal.current = term;
      let replay = true;
      let historyEnd: number | undefined;
      guardReplies(term, () => replay);
      updateLabel();
      term.textarea?.setAttribute("autocorrect", "off");
      term.textarea?.setAttribute("autocapitalize", "off");
      term.textarea?.setAttribute("spellcheck", "false");
      term.attachCustomKeyEventHandler(
        (event) => !(event.ctrlKey && event.code === "Backquote"),
      );
      const theme = new MutationObserver(() => {
        term.options.theme = colors();
      });
      theme.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      let frame = 0;
      let local: Size | undefined;
      let shared: Size | undefined;

      function claimSize() {
        if (
          !local ||
          exited ||
          (shared?.cols === local.cols && shared.rows === local.rows)
        )
          return;
        shared = local;
        out.resize(local.cols, local.rows);
      }

      function measure() {
        if (!element.clientWidth || !element.clientHeight || disposed) return;
        const font = element.clientWidth < 500 ? 12 : 13;
        if (term.options.fontSize !== font) term.options.fontSize = font;
        const proposed = fit.proposeDimensions();
        if (
          !proposed ||
          !Number.isFinite(proposed.cols) ||
          !Number.isFinite(proposed.rows)
        )
          return;
        const cols = Math.min(1000, proposed.cols);
        const rows = Math.min(500, proposed.rows);
        if (cols === local?.cols && rows === local.rows) return;
        local = { cols, rows };
        term.resize(cols, rows);
        claimSize();
      }
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(measure);
      });
      measure();
      observer.observe(element);
      term.textarea?.addEventListener("focus", claimSize);
      term.onData((data) => {
        claimSize();
        out.send(data);
      });
      term.onBinary((data) => {
        claimSize();
        out.send(data, true);
      });
      release = () => {
        terminal.current = null;
        theme.disconnect();
        observer.disconnect();
        cancelAnimationFrame(frame);
        term.textarea?.removeEventListener("focus", claimSize);
        term.dispose();
      };
      if (
        !exited &&
        matchMedia("(pointer:fine)").matches &&
        (document.activeElement === document.body ||
          document.activeElement?.closest("[data-terminal]"))
      ) {
        term.focus();
      }

      let cursor = 0;
      let more = false;
      while (!disposed) {
        const response = await dispatch(node, {
          plugin: "terminal",
          action: "read",
          payload: { id, cursor, waitMs: replay || more ? 0 : 1400 },
        }).catch((reason) => {
          if (reason === "busy") return null;
          throw reason;
        });
        if (disposed) return;
        if (response === null) {
          await new Promise((resolve) => setTimeout(resolve, 220));
          continue;
        }
        const packet = decode(response, cursor);
        if (packet.reset) {
          term.reset();
          replay = true;
          historyEnd = undefined;
          setTruncated(true);
        }
        historyEnd ??= packet.end;
        // A remote resize must not trigger a resize request back to the PTY.
        if (packet.size) {
          shared = packet.size;
          if (term.cols !== shared.cols || term.rows !== shared.rows)
            term.resize(shared.cols, shared.rows);
        }
        if (packet.data.length)
          await new Promise<void>((done) => term.write(packet.data, done));
        cursor = packet.next;
        more = packet.more;
        if (!more || (historyEnd !== undefined && cursor >= historyEnd))
          replay = false;
        if (packet.done) return;
      }
    }

    void attach(element).catch(() => {
      if (!disposed) setFailure("streamError");
    });
    return () => {
      disposed = true;
      out.detach();
      release();
    };
  }, [node, id, exited, dispatch, failure]);

  if (failure)
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-wrap items-center justify-center gap-2 px-4 text-xs text-muted-foreground"
      >
        {t(failure)}
        <Button variant="secondary" size="sm" onClick={() => setFailure(null)}>
          <RotateCw />
          {t("retry")}
        </Button>
      </div>
    );

  return (
    <>
      {truncated && (
        <div role="status" className="px-3 py-1 text-xs text-muted-foreground">
          {t("truncated")}
        </div>
      )}
      <div className="terminal-screen" ref={box} />
      {!exited && (
        <div className="terminal-keys">
          {keys.map(([name, sequence, Icon]) => (
            <Button
              type="button"
              key={name}
              size="sm"
              variant="ghost"
              className="min-w-8 flex-1 px-1 text-xs font-medium"
              aria-label={Icon ? t(name) : name}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => terminal.current?.input(sequence)}
            >
              {Icon ? <Icon aria-hidden="true" /> : name}
            </Button>
          ))}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("keyboard")}
            onClick={() => terminal.current?.focus()}
          >
            <Keyboard />
          </Button>
        </div>
      )}
    </>
  );
});
