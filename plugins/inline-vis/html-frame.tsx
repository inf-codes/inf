import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import { externalUrl } from "@inf.codes/ui/components/chat-response";
import { ExternalLink, X } from "@inf.codes/ui/components/icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppearance } from "../settings/theme";
import { frameTheme } from "./theme";

declare const __INF_VIS_FRAME__: { script: string; hash: string } | undefined;

const loader =
  typeof __INF_VIS_FRAME__ === "undefined" ? undefined : __INF_VIS_FRAME__;
// Only this fixed bootstrap may run before the second policy takes effect.
// No agent-provided strings are interpolated into this document.
export const frameDocument = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${loader?.hash ?? "'self'"} blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { color:var(--foreground); font:14px/1.5 var(--font-sans,system-ui,sans-serif);
  --brand:var(--primary);--chart-6:var(--foreground);--subtle-foreground:var(--muted-foreground);
  --surface-raised:var(--card);--surface-recessed:var(--muted) }
html,body{margin:0;background:transparent;overflow-wrap:anywhere;scrollbar-width:none}
body{display:flow-root}img,video,svg{max-width:100%}button,input,textarea,select{font:inherit}
</style>
${loader ? `<script>${loader.script}</script>` : '<script src="/inf-vis-frame.js"></script>'}
<meta http-equiv="Content-Security-Policy" content="script-src blob:">
</head><body></body></html>`;

export function frameHeight(value: number, limit = 2000) {
  return Math.min(limit, Math.max(80, Math.ceil(value)));
}

type Props = {
  html: string;
  limit?: number;
  title?: string;
};

// Keep a live page while more response text arrives. A change to an embedded
// stylesheet or script also counts, even when the main file's hash is stable.
export function HtmlFrame(props: Props) {
  const [page, setPage] = useState({ html: props.html, revision: 0 });
  if (page.html !== props.html)
    setPage({ html: props.html, revision: page.revision + 1 });
  return <Frame key={page.revision} {...props} />;
}

function Frame({ html, limit, title }: Props) {
  const { t } = useTranslation("inline-vis");
  const theme = useAppearance();
  const port = useRef<MessagePort | null>(null);
  const [height, setHeight] = useState(224);
  const [link, setLink] = useState<string>();
  useLayoutEffect(
    () => () => {
      port.current?.close();
      port.current = null;
    },
    [],
  );
  useEffect(() => {
    if (theme) port.current?.postMessage(frameTheme());
  }, [theme]);

  function attach(frame: HTMLIFrameElement) {
    if (!frame.contentWindow || port.current) return;
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    port1.onmessage = ({ data }) => {
      if (port.current !== port1) return;
      if (typeof data === "number" && Number.isFinite(data) && data >= 0)
        setHeight(data);
      // A frame can propose a URL, never navigate the app or open a window.
      else if (
        typeof data?.link === "string" &&
        data.link.length <= 2048 &&
        document.activeElement === frame
      )
        setLink(externalUrl(data.link));
    };
    frame.contentWindow.postMessage({ html, theme: frameTheme() }, "*", [
      port2,
    ]);
  }

  return (
    <>
      <iframe
        title={title ?? t("preview")}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="block w-full border-0"
        style={{ height: frameHeight(height, limit) }}
        srcDoc={frameDocument}
        onLoad={(event) => attach(event.currentTarget)}
      />
      {link && (
        <div className="flex items-center gap-2 rounded-md border px-2 text-xs">
          <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
          <a
            className="min-w-0 flex-1 truncate underline underline-offset-2"
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            {link}
          </a>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("close")}
            onClick={() => setLink(undefined)}
          >
            <X />
          </Button>
        </div>
      )}
    </>
  );
}
