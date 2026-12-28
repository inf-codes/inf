import type { ShellMessage } from "@inf.codes/mobile-bridge";
import { pageBridge } from "@inf.codes/mobile-bridge/page";
import type { Dispatch, Json, NetworkView } from "@inf.codes/plugin-sdk";
import { openNotification } from "@inf.codes/plugins/notifications";
import { externalUrl } from "@inf.codes/ui/components/chat-response";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    __infReceive?: (message: ShellMessage) => void;
  }
}

function mobilePage() {
  if (typeof document === "undefined" || window.top !== window) return;
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="inf-channel"]',
  );
  const channel = meta?.content;
  if (!channel || !window.ReactNativeWebView) return;
  meta?.remove();
  document.documentElement.dataset.mobileApp = "";
  const post = (message: object) => {
    window.ReactNativeWebView?.postMessage(
      JSON.stringify({ channel, ...message }),
    );
  };
  const page = pageBridge(
    post,
    (bar) => {
      const { dataset, style } = document.documentElement;
      if (bar.edge === "none") {
        if (!dataset.verticalBar) return;
        delete dataset.verticalBar;
        window.dispatchEvent(new Event("resize"));
        return;
      }
      let changed = dataset.verticalBar !== bar.edge;
      dataset.verticalBar = bar.edge;
      for (const key of [
        "inset",
        "top",
        "bottom",
        "offset",
        "width",
        "division",
        "gap",
      ] as const) {
        const value = bar[key];
        const name = `--bar-${key}`;
        const next = value === undefined ? "" : `${value}px`;
        if (style.getPropertyValue(name) === next) continue;
        style.setProperty(name, next);
        changed = true;
      }
      // A fold can resize the usable pane without moving a popup's anchor
      // or resizing the WebView. Let positioned overlays remeasure it.
      if (changed) window.dispatchEvent(new Event("resize"));
    },
    openNotification,
  );
  window.__infReceive = page.receive;
  window.addEventListener("inf-mobile-settings", () =>
    post({ type: "settings" }),
  );
  const root = document.documentElement;
  const announce = () =>
    post({
      type: "appearance",
      theme: root.dataset.theme ?? "dark",
      frame: root.dataset.customFrame,
      locale: root.lang === "ru" ? "ru" : "en",
    });
  new MutationObserver(announce).observe(root, {
    attributeFilter: ["data-theme", "data-custom-frame", "lang"],
  });
  announce();
  return page;
}

const mobile = mobilePage();

// A target="_blank" navigation has no destination in the desktop webview.
// Only forward an actual link activation in the main document to the OS.
if (typeof document !== "undefined" && isTauri() && window.top === window) {
  const open = (event: MouseEvent) => {
    if (!event.isTrusted || event.defaultPrevented || event.button > 1) return;
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(
            'a[target="_blank"][href]:not([download])',
          )
        : null;
    if (!link) return;
    event.preventDefault();
    const url = externalUrl(link.getAttribute("href") ?? "");
    if (url)
      void invoke("open_web_link", { url }).catch(() => {
        console.error("Could not open web link");
      });
  };
  document.addEventListener("click", open);
  document.addEventListener("auxclick", open);
}

export const dispatch: Dispatch =
  mobile?.dispatch ??
  ((target, action) => invoke<Json>("dispatch", { target, action }));

export async function connect(onView: (view: NetworkView) => void) {
  if (mobile) return mobile.subscribe(onView);
  if (!isTauri()) {
    onView({ local: null, nodes: {} });
    return;
  }
  const onUpdate = new Channel<NetworkView>(onView);
  await invoke("subscribe", { onUpdate });
}
