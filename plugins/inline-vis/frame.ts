import createDOMPurify from "dompurify";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { type DocumentSource, previewText } from "./contract";

// No script bootstrap, base URL, navigation, asset loader or messaging channel.
// The policy precedes every byte derived from a reply, file or theme.
const policy = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "script-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "img-src 'none'",
  "media-src 'none'",
  "font-src 'none'",
  "worker-src 'none'",
  "style-src 'unsafe-inline'",
].join("; ");

const tags =
  `#text a abbr article aside b bdi bdo blockquote br caption code col colgroup
dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i
ins kbd li main mark meter nav ol p pre progress q s samp section small span strong
style sub summary sup table tbody td tfoot th thead time tr u ul var wbr
svg g title desc defs path rect circle ellipse line polyline polygon text tspan
lineargradient radialgradient stop clippath marker`.split(/\s+/);
const attributes =
  `class id dir title lang role aria-label style open width height
value min max start colspan rowspan scope align viewbox preserveaspectratio
x y dx dy x1 x2 y1 y2 cx cy r rx ry fx fy d points transform fill fill-opacity
fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-opacity
stroke-dasharray stroke-dashoffset opacity color font-size font-weight font-family
text-anchor dominant-baseline vector-effect offset stop-color stop-opacity gradientunits
gradienttransform clip-path marker-end marker-start markerwidth markerheight orient refx refy`.split(
    /\s+/,
  );

// CSP is the resource boundary. Also discard styles with imports, escaped
// tokens or resource functions. Local SVG paint references are useful for charts.
export function localStyle(css: string) {
  return !/[<\\]|\/\*|@(?:import|font-face|namespace)|(?:url|src|image(?:-set)?|paint|expression)\s*\(/i.test(
    css.replace(/url\(#[\w-]+\)/gi, ""),
  );
}

function markdown(text: string) {
  // Avoid deeply nested containers and pathological GFM table padding.
  const lines = text.split(/\r\n?|\n/);
  if (
    lines.length > 4096 ||
    lines.some(
      (line) =>
        /(?:[>*_#~-][ \t]*){500,}/.test(line) || line.split("|").length > 128,
    )
  )
    throw Error("This document is too complex to preview.");
  return micromark(text, { extensions: [gfm()], htmlExtensions: [gfmHtml()] });
}

export function previewBody({ format, content }: DocumentSource) {
  if (!previewText(content)) throw Error("Invalid preview");
  // A template's inert document never attaches incoming nodes to the host.
  // In particular a parser must not start fetching images *before* sanitizing.
  const template = document.createElement("template");
  template.innerHTML = format === "markdown" ? markdown(content) : content;
  const fragment = template.content;
  if (fragment.querySelectorAll("*").length > 8192)
    throw Error("Too many elements");
  for (const image of fragment.querySelectorAll("img")) {
    image.replaceWith(image.alt ? `[${image.alt}]` : "");
  }
  for (const task of fragment.querySelectorAll('input[type="checkbox"]')) {
    task.replaceWith(task.hasAttribute("checked") ? "☑ " : "☐ ");
  }

  const purifier = createDOMPurify(window);
  if (!purifier.isSupported) throw Error("Unsupported WebView");
  purifier.addHook("uponSanitizeElement", (node, { tagName }) => {
    if (tagName === "style" && !localStyle(node.textContent ?? ""))
      node.textContent = "";
  });
  purifier.addHook("uponSanitizeAttribute", (_, attr) => {
    if (!localStyle(attr.attrValue)) attr.keepAttr = false;
  });
  return purifier.sanitize(fragment, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: attributes,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    KEEP_CONTENT: false,
  });
}

const roles = `background foreground muted muted-foreground card card-foreground
popover popover-foreground primary primary-foreground secondary secondary-foreground
accent accent-foreground brand border input ring destructive danger radius
font-sans font-mono chart-1 chart-2 chart-3 chart-4 chart-5`.split(/\s+/);

export function readTheme() {
  const style = getComputedStyle(document.documentElement);
  const mode = style.colorScheme === "dark" ? "dark" : "light";
  const values = [`color-scheme:${mode}`];
  for (const role of roles) {
    const value = style.getPropertyValue(`--${role}`).trim();
    if (
      value &&
      value.length <= 256 &&
      !/[;{}>]/.test(value) &&
      localStyle(value)
    )
      values.push(`--${role}:${value}`);
  }
  return values.join(";");
}

const defaults = `
*{box-sizing:border-box}
html{background:var(--background,Canvas);color:var(--foreground,CanvasText);font:14px/1.5 var(--font-sans,system-ui,sans-serif);overflow-wrap:anywhere;-webkit-text-size-adjust:100%}
body{margin:0}
svg{max-width:100%}
code,kbd,samp,pre{font-family:var(--font-mono,monospace)}
pre{overflow:auto}
summary{cursor:pointer}
:focus-visible{outline:2px solid var(--ring,currentColor);outline-offset:-2px}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;
const report = `
body{padding:12px}
body>:first-child{margin-top:0}
body>:last-child{margin-bottom:0}
h1,h2,h3,h4,h5,h6{margin:1em 0 .45em;line-height:1.3}
h1{font-size:1.35rem}
h2{font-size:1.2rem}
p,ul,ol,pre,blockquote,table{margin:.65em 0}
ul,ol{padding-inline-start:1.5em}
code,pre{background:var(--muted);border-radius:4px;padding:.1em .3em}
pre{padding:.75em}
pre code{padding:0}
blockquote{border-inline-start:3px solid var(--border);padding-inline-start:.85em;color:var(--muted-foreground)}
table{border-collapse:collapse;display:block;max-width:100%;overflow:auto}
th,td{border:1px solid var(--border);padding:4px 8px}
th{background:var(--muted)}
hr{border:0;border-top:1px solid var(--border)}
`;

export function frameDocument(body: string, theme: string, isReport: boolean) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{${theme}}${defaults}${isReport ? report : ""}</style></head><body dir="auto">${body}</body></html>`;
}
