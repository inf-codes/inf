import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import * as sdk from "./index";

const container = document.getElementById("app");
if (!container?.dataset.root) throw Error("Missing UI distribution policy");
const registry = new sdk.Registry(container.dataset.root);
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
    modules: {
      react: React,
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
  const client = new sdk.Client(async (method, params) => {
    if (!window.__TAURI__)
      throw Error("Open this workspace in the desktop app.");
    return window.__TAURI__.core.invoke("call", { method, params });
  });
  await client.refresh();
  const node = client.getSnapshot().state?.identity.nodeId;
  if (node) await views.restoreProfile(node);
  const stop = client.start();
  window.addEventListener("pagehide", stop, { once: true });
  createRoot(container).render(
    <sdk.Runtime client={client} registry={registry} views={views} />,
  );
});
