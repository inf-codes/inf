import { useSyncExternalStore } from "react";

// Routes are local to this webview. A paired machine changing its UI must not
// change the active view or the browser history of another device.
function snapshot() {
  return window.location.hash.slice(1) || "/";
}

function subscribe(notify: () => void) {
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  window.addEventListener("inf-route", notify);
  return () => {
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
    window.removeEventListener("inf-route", notify);
  };
}

export function useRoute() {
  return useSyncExternalStore(subscribe, snapshot, () => "/");
}

export function navigateTo(route: string, replace = false) {
  if (!/^\/(?:[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*)?$/.test(route))
    throw new Error("Invalid page path");
  if (route === snapshot()) return;
  window.history[replace ? "replaceState" : "pushState"](null, "", `#${route}`);
  window.dispatchEvent(new Event("inf-route"));
}

export function settingsRoute(plugin: string, page: string) {
  return `/settings/${plugin}/${page}`;
}
