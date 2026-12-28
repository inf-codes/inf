import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type PluginContext,
  PluginSlot,
} from "@inf.codes/plugin-sdk";
import { useAppearance } from "@inf.codes/plugins/theme";
import { Button } from "@inf.codes/ui/components/button";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchApp, handleRequest, positions, publicNodes } from "./permissions";
import { usePreferences } from "./preferences";
import type { Boot, Position, ViewProps } from "./protocol";

interface Props extends PluginContext {
  id: string;
  page?: string;
}

declare const __INF_MOBILE_FRAME__:
  | { script: string; hash: string }
  | undefined;
const inlineFrame =
  typeof __INF_MOBILE_FRAME__ === "undefined"
    ? undefined
    : __INF_MOBILE_FRAME__;
const frameDocument = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${inlineFrame ? inlineFrame.hash : "'self'"} blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
</head>
<body><div id="extension"></div>
${inlineFrame ? `<script>${inlineFrame.script}</script>` : '<script src="/inf-plugin-frame.js" defer></script>'}
</body></html>`;

function sharedStyles() {
  const rules: string[] = [];
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules)
        if (!(rule instanceof CSSFontFaceRule || rule instanceof CSSImportRule))
          rules.push(rule.cssText);
    } catch {
      // Ignore inaccessible third-party stylesheets.
    }
  }
  rules.push(`html,body{height:auto;overflow:clip;background:transparent}
  body{font-size:var(--text-ui);line-height:1.5}
  #extension{display:flow-root;overflow-wrap:anywhere}
  @media (pointer:coarse){button{min-height:40px}input,textarea,select{font-size:16px}}`);
  return rules.join("\n");
}

function NestedSlot({ box, port }: { box: Position; port: MessagePort }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      port.postMessage({
        type: "size",
        name: box.name,
        height: element.offsetHeight,
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [port, box.name]);
  return (
    <div
      ref={ref}
      className="absolute"
      style={{ left: box.left, top: box.top, width: box.width }}
    >
      <PluginSlot name={box.name} />
    </div>
  );
}

function Surface({
  id,
  page,
  state,
  dispatch,
  digest,
  title,
}: Props & { digest: string; title: string }) {
  const { t, i18n } = useTranslation("workbench");
  const theme = useAppearance();
  const { settings, save } = usePreferences(id);
  const [attempt, retry] = useState(0);
  const [failure, setFailure] = useState(false);
  const [code, setCode] = useState<string>();
  const [layout, setLayout] = useState<{
    height: number;
    slots: Position[];
    channel?: MessagePort;
  }>({
    height: 0,
    slots: [],
  });
  const port = useRef<MessagePort | null>(null);
  const timeout = useRef<number | undefined>(undefined);
  const context = useRef({ state, dispatch });
  const sources = state.catalog.get(id)?.sources.join(",") ?? "";
  const props = useMemo<ViewProps>(
    () => ({
      local: state.local,
      page,
      locale: i18n.language === "ru" ? "ru" : "en",
      theme: typeof theme === "string" ? theme : theme.mode,
      colors: typeof theme === "string" ? undefined : theme.variables,
      settings,
      nodes: publicNodes(state),
    }),
    [state, page, i18n.language, theme, settings],
  );

  useLayoutEffect(() => {
    context.current = { state, dispatch };
    port.current?.postMessage({ type: "state", props });
  }, [state, dispatch, props]);

  useEffect(() => {
    if (code) return;
    let active = true;
    setFailure(false);
    void fetchApp(dispatch, id, digest, sources ? sources.split(",") : []).then(
      (value) => {
        if (active) setCode(value);
      },
      () => {
        if (active) setFailure(true);
      },
    );
    return () => {
      active = false;
    };
  }, [dispatch, id, digest, sources, code, attempt]);

  function close() {
    window.clearTimeout(timeout.current);
    port.current?.close();
    port.current = null;
  }
  useLayoutEffect(() => close, []);

  function fail() {
    close();
    setFailure(true);
  }

  function attach(frame: HTMLIFrameElement) {
    if (!code || port.current || !frame.contentWindow) return fail();
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    timeout.current = window.setTimeout(fail, 8000);
    port1.onmessage = ({ data }) => {
      if (
        port.current !== port1 ||
        typeof data !== "string" ||
        data.length > 65536
      )
        return;
      try {
        const message = JSON.parse(data);
        if (!isObject(message)) return;
        if (message.type === "ready") window.clearTimeout(timeout.current);
        else if (message.type === "failed") fail();
        else if (
          message.type === "layout" &&
          typeof message.height === "number" &&
          Number.isFinite(message.height)
        ) {
          setLayout({
            channel: port1,
            height: Math.max(0, Math.min(4096, message.height)),
            slots: positions(message.slots),
          });
        } else if (Number.isSafeInteger(message.id)) {
          const reply = (ok: boolean, value: unknown) => {
            if (port.current === port1)
              port1.postMessage({ type: "result", id: message.id, ok, value });
          };
          void handleRequest(context.current, id, digest, message, save).then(
            (value) => reply(true, value),
            (error) =>
              reply(
                false,
                typeof error === "string"
                  ? error
                  : (error?.message ?? "failed"),
              ),
          );
        }
      } catch {
        fail();
      }
    };
    const boot: Boot = { code, props, css: sharedStyles() };
    // A sandbox without allow-same-origin has an opaque target origin. Only
    // this specific contentWindow receives the private MessagePort.
    frame.contentWindow.postMessage(boot, "*", [port2]);
  }

  if (failure)
    return (
      <div
        role="alert"
        className="ui-card ui-row ui-reveal px-4 text-(length:--text-ui) text-muted-foreground [overflow-wrap:anywhere]"
      >
        {t("extensionError", { name: title })}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setLayout({ height: 0, slots: [] });
            setCode(undefined);
            retry(attempt + 1);
            setFailure(false);
          }}
        >
          {t("retry")}
        </Button>
      </div>
    );
  if (!code) return null;
  return (
    <div
      className="relative w-full overflow-clip"
      style={{ height: layout.height }}
    >
      <iframe
        title={title}
        className="block size-full border-0"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={frameDocument}
        onLoad={(event) => attach(event.currentTarget)}
      />
      {layout.slots.map(
        (box) =>
          layout.channel && (
            <NestedSlot key={box.name} box={box} port={layout.channel} />
          ),
      )}
    </div>
  );
}

export function Extension(props: Props) {
  const entry = props.state.catalog.get(props.id);
  if (!entry?.digest || entry.status !== "enabled") return null;
  return (
    <Surface
      key={entry.digest}
      {...props}
      title={entry.manifest.title}
      digest={entry.digest}
    />
  );
}
