import * as React from "react";
import * as jsx from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import { type DesktopBridge, desktopUpdates } from "./app-updates";
import { controls, primitives } from "./controls";
import * as sdk from "./index";
import { mobileTransport } from "./mobile";

const container = document.getElementById("app");
const scheme = matchMedia("(prefers-color-scheme: dark)");
function setTheme() {
  document.documentElement.classList.toggle("dark", scheme.matches);
}
scheme.addEventListener("change", setTheme);
setTheme();
if (!container?.dataset.root) throw Error("Missing UI distribution policy");
const registry = new sdk.Registry(
  container.dataset.root,
  container.dataset.required?.split(","),
);
const views = new sdk.LocalViews(
  registry,
  container.dataset.publisher ?? "",
  async () => {
    if (!window.__TAURI__) return [];
    return (await window.__TAURI__.core.invoke("view_catalog", {})) as string[];
  },
);

// The build pins the publisher for both local and relayed view releases.
Object.assign(window, {
  __INF_UI__: {
    // Independent bundles may emit the same utility at different positions.
    // Scope native elements without adding wrapper nodes around slotted views.
    jsxFor(id: string) {
      const wrap =
        (create: typeof jsx.jsx): typeof jsx.jsx =>
        (type, props, key) =>
          create(
            type,
            typeof type === "string" || primitives.has(type)
              ? { ...(props as object), "data-inf-view": id }
              : props,
            key,
          );
      return {
        Fragment: jsx.Fragment,
        jsx: wrap(jsx.jsx),
        jsxs: wrap(jsx.jsxs),
      };
    },
    modules: {
      ...controls,
      react: React,
      "react-dom": ReactDOM,
      "react/jsx-runtime": jsx,
      "@inf.codes/ui-runtime": sdk,
    },
    register: views.register,
    stage: views.stage,
  },
});

declare global {
  interface Window {
    __INF_PLUGIN_RELOAD__?: sdk.WatchPlugins;
    __TAURI__?: {
      core: DesktopBridge;
    };
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const mobile = Boolean(window.ReactNativeWebView);
  if (mobile) document.documentElement.dataset.mobileApp = "";
  if (
    !mobile &&
    "__TAURI_INTERNALS__" in window &&
    navigator.platform.startsWith("Mac") &&
    navigator.maxTouchPoints === 0
  ) {
    document.documentElement.dataset.macWindow = "";
  }
  const updates = mobile ? undefined : desktopUpdates(window.__TAURI__?.core);
  const client = new sdk.Client(
    mobile
      ? mobileTransport()
      : async (method, params) => {
          if (method === "updates.info") return updates?.read();
          if (method === "updates.action") return updates?.read(params);
          if (!window.__TAURI__)
            throw Error("Open this workspace in the desktop app.");
          return window.__TAURI__.core.invoke("call", { method, params });
        },
    mobile,
  );
  // Mount the phone's connection status while the first remote snapshot
  // is in flight. start() already performs an immediate refresh.
  if (!mobile) await client.refresh();
  const unsubscribe = views.connect(
    client,
    mobile ? undefined : window.__INF_PLUGIN_RELOAD__,
  );
  const stop = client.start();
  window.addEventListener(
    "pagehide",
    () => {
      unsubscribe();
      updates?.stop();
      stop();
    },
    { once: true },
  );
  createRoot(container).render(
    <sdk.Runtime client={client} registry={registry} views={views} />,
  );
});
