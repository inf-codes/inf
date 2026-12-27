// Standalone entry. This code and the page it displays run only inside an
// opaque-origin iframe. There is deliberately no RPC or application SDK here.
import type { FrameTheme } from "./theme";

function applyTheme({ appearance, variables }: FrameTheme) {
  const root = document.documentElement;
  root.style.colorScheme = appearance;
  root.classList.toggle("dark", appearance === "dark");
  for (const [name, value] of Object.entries(variables))
    root.style.setProperty(name, value);
}

function observeSize(port: MessagePort) {
  let last = 0;
  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const body = document.body;
      const height = Math.ceil(
        Math.max(body.getBoundingClientRect().bottom, body.scrollHeight),
      );
      if (height !== last) {
        last = height;
        port.postMessage(height);
      }
    });
  }
  new ResizeObserver(schedule).observe(document.body);
  new MutationObserver(schedule).observe(document.body, {
    attributes: true,
    childList: true,
    subtree: true,
    characterData: true,
  });
  schedule();
}

// Creating URLs here keeps scripts in the sandbox's own origin. The host
// never evaluates user HTML, relaxes its CSP or receives script results.
async function run(source: string, module = false) {
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  const script = document.createElement("script");
  if (module) script.type = "module";
  script.src = url;
  try {
    await new Promise<void>((resolve) => {
      script.onload = script.onerror = () => resolve();
      document.head.append(script);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function mount(html: string, port: MessagePort, theme: FrameTheme) {
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const element of page.querySelectorAll(
    "base,meta,link,iframe,object,embed",
  ))
    element.remove();
  const scripts: { body: string; module: boolean }[] = [];
  for (const tag of page.querySelectorAll("script")) {
    const type = tag.type.trim().toLowerCase();
    if (type && !/^(?:module|(?:text|application)\/javascript)$/.test(type))
      continue;
    const src = tag.getAttribute("src");
    const prefix = "data:text/javascript;base64,";
    if (src === null)
      scripts.push({ body: tag.textContent ?? "", module: type === "module" });
    else if (src.startsWith(prefix)) {
      try {
        const binary = atob(src.slice(prefix.length));
        const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
        scripts.push({
          body: new TextDecoder().decode(bytes),
          module: type === "module",
        });
      } catch {
        // A bad embedded resource should not hide the rest of the page.
      }
    }
    tag.remove();
  }

  // Event attributes are blocked by the application CSP. Bind them with the
  // same sandbox-local script mechanism as ordinary script elements.
  const handlers: string[] = [];
  for (const element of page.querySelectorAll("*")) {
    for (const attribute of Array.from(element.attributes)) {
      if (!/^on[a-z]+$/.test(attribute.name)) continue;
      element.removeAttribute(attribute.name);
      if (!(attribute.name in element)) continue;
      const marker = `data-inf-handler-${handlers.length}`;
      element.setAttribute(marker, "");
      handlers.push(
        'document.querySelector("[' +
          marker +
          ']").' +
          attribute.name +
          "=function(event){\n" +
          attribute.value +
          "\n};",
      );
    }
  }
  for (const { name, value } of page.documentElement.attributes)
    document.documentElement.setAttribute(name, value);
  document.head.append(...Array.from(page.head.childNodes));
  document.body.replaceWith(page.body);
  applyTheme(theme);
  port.onmessage = ({ data }) => applyTheme(data);
  observeSize(port);
  if (handlers.length) await run(handlers.join("\n"));
  for (const script of scripts) await run(script.body, script.module);
  document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
  window.dispatchEvent(new Event("load"));
}

function boot(event: MessageEvent<{ html: string; theme: FrameTheme }>) {
  const port = event.ports[0];
  if (event.source !== parent || !port) return;
  window.removeEventListener("message", boot);
  document.addEventListener(
    "click",
    (event) => {
      const link =
        event.target instanceof Element && event.target.closest("a[href]");
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href");
      if (href?.startsWith("#"))
        document.getElementById(href.slice(1))?.scrollIntoView();
      else if (event.isTrusted && href) port.postMessage({ link: href });
    },
    true,
  );
  void mount(event.data.html, port, event.data.theme);
}

window.addEventListener("message", boot);
