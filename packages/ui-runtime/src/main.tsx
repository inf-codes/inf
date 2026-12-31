import * as React from "react";
import * as jsx from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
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

// The desktop distribution only loads the local, trusted views selected by
// build.ts. A remote transport can supply the same Client API to Runtime.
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
    __TAURI__?: {
      core: { invoke(command: string, args: object): Promise<unknown> };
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
  const client = new sdk.Client(
    mobile
      ? mobileTransport()
      : async (method, params) => {
          if (!window.__TAURI__)
            throw Error("Open this workspace in the desktop app.");
          return window.__TAURI__.core.invoke("call", { method, params });
        },
    mobile,
  );
  await client.refresh();
  const node = mobile ? "mobile" : client.getSnapshot().state?.identity.nodeId;
  if (node) await views.restoreProfile(node);
  const stop = client.start();
  window.addEventListener("pagehide", stop, { once: true });
  createRoot(container).render(
    <sdk.Runtime client={client} registry={registry} views={views} />,
  );
});
