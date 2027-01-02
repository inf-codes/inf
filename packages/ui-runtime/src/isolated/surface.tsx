import { Button } from "@inf.codes/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon, type Selection } from "../index";
import { check, type RecordValue, record } from "./policy";

// Validate on the window side, even if a plugin implements the transport
// itself. No HTML, URLs, custom elements, form submission, refs or raw events.
const tags = new Set(
  "article aside b blockquote br button code dd details div dl dt em fieldset footer h1 h2 h3 h4 h5 h6 header hr i input kbd label legend li main mark nav ol option p pre progress section select small span strong summary table tbody td textarea th thead time tr ul".split(
    " ",
  ),
);
const attributes = new Set(
  "aria-label aria-pressed aria-selected aria-expanded aria-live aria-disabled aria-checked aria-hidden className checked colSpan defaultChecked defaultValue disabled hidden htmlFor id max maxLength min multiple open placeholder readOnly required role rows rowSpan step title value".split(
    " ",
  ),
);
const events = new Set([
  "onClick",
  "onChange",
  "onInput",
  "onKeyDown",
  "onKeyUp",
  "onBlur",
  "onFocus",
  "onDoubleClick",
]);
const inputTypes = new Set([
  "text",
  "number",
  "checkbox",
  "radio",
  "range",
  "search",
  "date",
  "color",
]);

export interface SurfaceEvent {
  type: string;
  isTrusted: boolean;
  target: { value?: string; checked?: boolean };
  key?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}
type EventHandler = (key: string, event: SurfaceEvent) => void;
type NodeValue =
  | string
  | null
  | { tag: string; props: RecordValue; children: NodeValue[]; id: number };
const unitless = new Set([
  "flex",
  "flexGrow",
  "flexShrink",
  "opacity",
  "fontWeight",
  "lineHeight",
  "order",
  "zIndex",
  "scale",
  "aspectRatio",
  "gridColumn",
  "gridRow",
]);

type Glyph = { body: string; width?: number; height?: number };
declare const __INF_ISOLATED_ICONS__: Record<string, Glyph>;
// Only images bundled with the app can appear outside a plugin document.
export function pluginIcon(icon?: string) {
  const icons = __INF_ISOLATED_ICONS__;
  return icons[icon ?? ""] ?? icons["ph:plug"];
}

function safeStyle(value: unknown) {
  check(record(value));
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, item]) =>
          /^(?:[a-z][a-zA-Z]*|--[a-zA-Z][\w-]*)$/.test(key) &&
          key !== "cssText" &&
          !(key in Object.prototype) &&
          (typeof item === "string" || typeof item === "number"),
      )
      .map(([key, item]) => [
        key,
        typeof item === "number" && !key.startsWith("--") && !unitless.has(key)
          ? `${String(item)}px`
          : item,
      ]),
  );
}

export function treeContent(tree: unknown) {
  const ids = new Set<number>();
  let count = 0;
  function render(value: unknown, depth: number): NodeValue {
    check(depth < 40 && ++count < 2500);
    if (value === null || typeof value === "string") return value;
    check(
      record(value) &&
        typeof value.tag === "string" &&
        typeof value.id === "number" &&
        Number.isSafeInteger(value.id) &&
        !ids.has(value.id) &&
        record(value.props) &&
        Array.isArray(value.children),
    );
    const { tag, props, children, id } = value;
    if (!tags.has(tag)) return null;
    ids.add(id);
    const safe: RecordValue = {};
    for (const [key, item] of Object.entries(props)) {
      if (
        attributes.has(key) &&
        ["string", "number", "boolean"].includes(typeof item)
      )
        safe[key] = item;
      if (key === "style" && item) safe.style = safeStyle(item);
      if (events.has(key) && item === true) safe[key] = true;
    }
    if (tag === "button") safe.type = "button";
    if (tag === "input") {
      safe.type =
        typeof props.type === "string" && inputTypes.has(props.type)
          ? props.type
          : "text";
      safe.autoComplete = "off";
    }
    return {
      tag,
      id,
      props: safe,
      children: children.map((child) => render(child, depth + 1)),
    };
  }
  check(Array.isArray(tree));
  return tree.map((node) => render(node, 0));
}

export const documentHash =
  "sha256-qepCUTeqQ51DAm0SJPFUVk1CgHzqint191t/lSDhCDU=";
declare const __INF_DOCUMENT_SOURCE__: string;

const documentSource =
  () => `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src '${documentHash}'; style-src 'unsafe-inline'; frame-src 'none'; form-action 'none'; base-uri 'none'"><style>
* { box-sizing:border-box }
body { margin:0; color:var(--foreground); font:14px/1.5 system-ui,sans-serif; overflow-wrap:anywhere; }
button, input, textarea, select { font:inherit; color:inherit; background:var(--background); border:1px solid var(--border); border-radius:7px; padding:5px 10px; }
button:not(:disabled) { cursor:pointer }
button:not(:disabled):hover { background:var(--accent) }
button:disabled { opacity:.5 }
:focus-visible { outline:2px solid var(--ring); outline-offset:2px }
</style><body><script>${__INF_DOCUMENT_SOURCE__}</script></body>`;
const palette = [
  "background",
  "foreground",
  "muted",
  "muted-foreground",
  "border",
  "accent",
  "accent-foreground",
  "primary",
  "primary-foreground",
  "ring",
  "card",
  "canvas",
  "surface",
  "danger",
  "separator",
];

interface SurfaceProps {
  owner: string;
  icon?: string;
  panel?: Selection["rightPanel"];
  name: string;
  area?: string;
  css: string;
  tree: unknown[];
  dispatch: EventHandler;
  close(): void;
  fail(): void;
}

// WebKit also blocks parent event callbacks in a scripts-disabled document.
// A unique opaque origin and a single CSP-pinned script keep DOM rendering
// separate from both the app and the plugin's worker.
function DocumentSurface({
  owner,
  name,
  css,
  area,
  content,
  dispatch,
  fail,
}: SurfaceProps & { content: NodeValue[] }) {
  const [frame, setFrame] = useState<HTMLIFrameElement>();
  const channel = useRef<MessagePort | null>(null);
  const listener = useRef(dispatch);
  const full =
    area === "workbench.pages/v1" ||
    area === "workbench.sidebar.pages/v1" ||
    name === "workbench.panel.bottom/v1" ||
    name === "workbench.right/v1";
  const inline = !area && !full;
  useLayoutEffect(() => {
    listener.current = dispatch;
  });
  useLayoutEffect(() => {
    if (!frame?.contentWindow) return;
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    port1.onmessageerror = fail;
    port1.onmessage = ({ data }) => {
      if (data.failed) return fail();
      if (data.event) return listener.current(data.key, data.event);
      if (inline)
        frame.style.width = `${Math.min(320, Math.ceil(data.width))}px`;
      frame.style.height = `${Math.min(inline ? 160 : 1600, Math.ceil(data.height))}px`;
      frame.style.pointerEvents = "auto";
      frame.dataset.ready = "true";
    };
    frame.contentWindow.postMessage(null, "*", [port2]);
    port1.postMessage({ css, inline, full });
    const root = document.documentElement;
    const theme = () => {
      const style = getComputedStyle(root);
      const paletteValues: Record<string, string> = {
        "color-scheme": style.colorScheme,
      };
      for (const token of palette)
        paletteValues[`--${token}`] = style.getPropertyValue(`--${token}`);
      port1.postMessage({
        theme: paletteValues,
        lang: root.lang,
        dir: root.dir,
      });
    };
    theme();
    const changes = new MutationObserver(theme);
    changes.observe(root, {
      attributes: true,
      attributeFilter: ["style", "class", "data-theme", "lang", "dir"],
    });
    return () => {
      changes.disconnect();
      port1.close();
      channel.current = null;
    };
  }, [frame, css, inline, full, fail]);
  useLayoutEffect(() => {
    if (frame) channel.current?.postMessage({ tree: content });
  }, [frame, content]);
  return (
    <iframe
      data-inf-view={owner}
      title={`${owner} · ${area ?? name}`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={documentSource()}
      onLoad={(e) => setFrame(e.currentTarget)}
      style={{
        width: inline ? 1 : "100%",
        height: full ? "100%" : 1,
        pointerEvents: full ? "auto" : "none",
        maxWidth: "100%",
        minWidth: 0,
        minHeight: 0,
        border: 0,
        display: "block",
        flex: full ? "1 1 auto" : undefined,
      }}
    />
  );
}

export function Surface(props: SurfaceProps) {
  const { name, owner, tree, dispatch, area, close } = props;
  const content = treeContent(tree);
  // A workbench tool is a host-owned button so keyboard ordering, hiding
  // and dragging continue to work. Author markup stays inside the document.
  const button = content[0];
  if (
    name === "workbench.tools/v1" &&
    tree.length === 1 &&
    record(button) &&
    button.tag === "button" &&
    record(button.props)
  ) {
    const label =
      [
        button.props["aria-label"],
        button.props.title,
        ...(Array.isArray(button.children) ? button.children : []),
      ].find((s): s is string => typeof s === "string" && !!s.trim()) ?? owner;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-inf-view={owner}
        title={`${label} · ${owner}`}
        aria-label={label}
        aria-pressed={button.props["aria-pressed"] === true}
        disabled={button.props.disabled === true}
        style={{
          width: "clamp(36px, 100px - 8vw, 44px)",
          height: "clamp(36px, 100px - 8vw, 44px)",
          flexShrink: 0,
          background:
            button.props["aria-pressed"] === true
              ? "var(--primary)"
              : undefined,
          color:
            button.props["aria-pressed"] === true
              ? "var(--primary-foreground)"
              : "var(--muted-foreground)",
        }}
        onClick={(event) => {
          event.stopPropagation();
          dispatch(`${button.id}:onClick`, {
            isTrusted: event.isTrusted,
            type: "click",
            target: {},
          });
        }}
      >
        <Icon glyph={pluginIcon(props.icon)} size={20} />
      </Button>
    );
  }
  if (!area && !props.panel && !content.some((node) => node !== null))
    return null;
  const frame = <DocumentSurface {...props} content={content} />;
  const { panel } = props;
  if (panel) {
    const dismiss = () => panel.show();
    if (panel.compact)
      return (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) dismiss();
          }}
        >
          <SheetContent
            side="right"
            style={panel.sheet?.style}
            showCloseButton={!panel.header}
          >
            {panel.sheet?.divider}
            <SheetTitle className={panel.header ? "sr-only" : undefined}>
              {owner}
            </SheetTitle>
            {panel.header?.(`Close ${owner}`)}
            {frame}
          </SheetContent>
        </Sheet>
      );
    return (
      <aside
        aria-label={owner}
        style={{
          display: "flex",
          flexDirection: "column",
          minWidth: 0,
          minHeight: 0,
          flex: 1,
        }}
      >
        {panel.header?.(`Close ${owner}`) ?? (
          <Button type="button" size="sm" variant="ghost" onClick={dismiss}>
            Close {owner}
          </Button>
        )}
        {frame}
      </aside>
    );
  }
  if (area !== "workbench.pages/v1") return frame;
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation">
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            ← Back
          </Button>
        </div>
        <strong
          style={{
            overflow: "hidden",
            whiteSpace: "nowrap",
            textOverflow: "ellipsis",
          }}
        >
          {owner}
        </strong>
        <span
          style={{
            color: "var(--muted-foreground)",
            fontSize: 12,
            marginInlineStart: 8,
          }}
        >
          Isolated
        </span>
      </header>
      <div className="workspace-panels">{frame}</div>
    </>
  );
}
