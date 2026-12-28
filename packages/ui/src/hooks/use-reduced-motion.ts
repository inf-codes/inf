import { useSyncExternalStore } from "react";

const key = "inf.codes.reduce-motion";
const system =
  typeof window !== "undefined"
    ? window.matchMedia?.("(prefers-reduced-motion: reduce)")
    : undefined;
const listeners = new Set<() => void>();
let preference = false;
let initialized = false;

function reduced() {
  return preference || !!system?.matches;
}

function notify() {
  if (initialized)
    document.documentElement.toggleAttribute("data-reduced-motion", reduced());
  for (const listener of listeners) listener();
}

// The shared UI can also render outside Inf. Only the app opts into its
// per-device override. A system request always takes precedence.
export function initializeMotion() {
  initialized = true;
  try {
    preference = window.localStorage.getItem(key) === "true";
  } catch {
    // WebViews can disable storage.
  }
  system?.addEventListener("change", notify);
  notify();
}

export function setReducedMotion(value: boolean) {
  preference = value;
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Keep the preference for this window.
  }
  notify();
}

function subscribe(listener: () => void) {
  if (!initialized && !listeners.size)
    system?.addEventListener("change", notify);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!initialized && !listeners.size)
      system?.removeEventListener("change", notify);
  };
}

const server = () => false;

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, reduced, server);
}

export function useSystemReducedMotion() {
  return useSyncExternalStore(subscribe, () => !!system?.matches, server);
}
