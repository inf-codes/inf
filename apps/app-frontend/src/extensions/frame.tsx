// This entry runs only inside an opaque-origin sandbox. It has no Tauri imports.
import type { Json } from "@inf.codes/plugin-sdk";
import type { AppProps } from "@inf.codes/plugin-sdk/app";
import * as badge from "@inf.codes/ui/components/badge";
import * as button from "@inf.codes/ui/components/button";
import * as input from "@inf.codes/ui/components/input";
import * as label from "@inf.codes/ui/components/label";
import * as textarea from "@inf.codes/ui/components/textarea";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import type { Boot, FromHost, Request, ViewProps } from "./protocol";

const modules = new Map<string, unknown>([
  ["react", React],
  ["react/jsx-runtime", jsx],
  ["@inf.codes/ui/components/badge", badge],
  ["@inf.codes/ui/components/button", button],
  ["@inf.codes/ui/components/input", input],
  ["@inf.codes/ui/components/label", label],
  ["@inf.codes/ui/components/textarea", textarea],
]);

function load(code: string) {
  const bundle = { exports: {} as { default?: React.ComponentType<AppProps> } };
  Object.assign(window, {
    module: bundle,
    exports: bundle.exports,
    require: (id: string) => {
      if (!modules.has(id)) throw Error("Unknown import");
      return modules.get(id);
    },
  });
  return new Promise<React.ComponentType<AppProps>>((resolve, reject) => {
    const script = document.createElement("script");
    const url = URL.createObjectURL(
      new Blob([code], { type: "text/javascript" }),
    );
    script.src = url;
    script.onload = () => {
      URL.revokeObjectURL(url);
      if (bundle.exports.default) resolve(bundle.exports.default);
      else reject(Error("Missing app"));
    };
    script.onerror = () => {
      URL.revokeObjectURL(url);
      reject(Error("Invalid app"));
    };
    document.head.append(script);
  });
}

async function start(port: MessagePort, { code, css, props }: Boot) {
  const container = document.getElementById("extension");
  if (!container) throw Error("Missing frame root");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const post = (value: unknown) => port.postMessage(JSON.stringify(value));
  const failed = () => post({ type: "failed" });
  const root = createRoot(container, { onUncaughtError: failed });
  const pending = new Map<
    number,
    { resolve: (value: Json) => void; reject: (reason: Error) => void }
  >();
  let next = 0;
  function request(input: Request) {
    return new Promise<Json>((resolve, reject) => {
      const id = ++next;
      const message = JSON.stringify({ ...input, id });
      if (message.length > 65536) throw Error("too_large");
      pending.set(id, { resolve, reject });
      port.postMessage(message);
    });
  }
  const call: AppProps["call"] = (plugin, method, payload = null, target) =>
    request({ type: "call", plugin, method, payload, target });
  const saveSettings: AppProps["saveSettings"] = async (settings) => {
    await request({ type: "save", settings });
  };

  // Only geometry crosses the boundary. Children are rendered by the trusted
  // host, so this frame never receives another plugin's code or message port.
  const spaces = new Map<string, HTMLDivElement>();
  let last = "";
  function report() {
    if (!container?.offsetWidth) return;
    const slots = Array.from(spaces, ([name, element]) => {
      const { top, left, width } = element.getBoundingClientRect();
      return { name, top, left, width };
    });
    const data = JSON.stringify({
      type: "layout",
      height: container.offsetHeight,
      slots,
    });
    if (last !== data) {
      last = data;
      port.postMessage(data);
    }
  }
  const observe = new ResizeObserver(report);
  observe.observe(container);
  new MutationObserver(report).observe(container, {
    subtree: true,
    attributes: true,
    childList: true,
    characterData: true,
  });
  function Slot({ name }: { name: string }) {
    const ref = React.useRef<HTMLDivElement>(null);
    React.useLayoutEffect(() => {
      const element = ref.current;
      if (!element || spaces.has(name)) return;
      spaces.set(name, element);
      observe.observe(element);
      report();
      return () => {
        observe.unobserve(element);
        spaces.delete(name);
        report();
      };
    }, [name]);
    return <div ref={ref} data-plugin-slot={name} />;
  }

  let state = props;
  let lastColors: Record<string, string> = {};
  let App: React.ComponentType<AppProps> | undefined;
  function render({ theme, colors, ...next }: ViewProps) {
    const html = document.documentElement;
    for (const key of Object.keys(lastColors)) html.style.removeProperty(key);
    lastColors = colors ?? {};
    for (const [key, value] of Object.entries(lastColors))
      html.style.setProperty(key, value);
    html.toggleAttribute("data-custom-frame", !!colors);
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme !== "light");
    document.documentElement.lang = next.locale;
    if (App)
      root.render(
        <App {...next} Slot={Slot} call={call} saveSettings={saveSettings} />,
      );
  }
  port.onmessage = ({ data }: MessageEvent<FromHost>) => {
    if (data.type === "result") {
      const task = pending.get(data.id);
      if (!task) return;
      pending.delete(data.id);
      if (data.ok) task.resolve(data.value);
      else task.reject(Error(String(data.value)));
    } else if (data.type === "state") {
      state = data.props;
      render(state);
    } else if (data.type === "size") {
      const element = spaces.get(data.name);
      if (element) element.style.height = `${data.height}px`;
    }
  };
  App = await load(code);
  render(state);
  post({ type: "ready" });
}

function boot(event: MessageEvent<Boot>) {
  if (event.source !== parent || !event.ports[0]) return;
  window.removeEventListener("message", boot);
  const port = event.ports[0];
  void start(port, event.data).catch(() =>
    port.postMessage(JSON.stringify({ type: "failed" })),
  );
}
window.addEventListener("message", boot);
