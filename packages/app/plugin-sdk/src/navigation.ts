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
  const state = replace ? window.history.state : { infFrom: snapshot() };
  window.history[replace ? "replaceState" : "pushState"](
    state,
    "",
    `#${route}`,
  );
  window.dispatchEvent(new Event("inf-route"));
}

// Reuse a parent entry on touch devices so Android Back does not reopen the
// child just closed with the title bar. Deep links may have no parent entry.
export function navigateBack(parent: string) {
  if (window.history.state?.infFrom === parent) window.history.back();
  else navigateTo(parent, true);
}

export function settingsRoute(plugin: string, page: string) {
  return `/settings/${plugin}/${page}`;
}
