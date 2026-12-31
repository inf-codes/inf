import { useSyncExternalStore } from "react";

// Independently updated views share the current window's display labels.
// Always route using the original device ID, never a user-provided name.
const change = "inf:device-names";
const empty = new Map<string, string>();
type Host = Window & { infDeviceNames?: ReadonlyMap<string, string> };
function snapshot() {
  return (window as Host).infDeviceNames ?? empty;
}

export function publishDeviceNames(names: Map<string, string>) {
  const previous = snapshot();
  if (
    previous.size === names.size &&
    [...names].every(([id, name]) => previous.get(id) === name)
  )
    return;
  (window as Host).infDeviceNames = names;
  window.dispatchEvent(new Event(change));
}

function subscribe(listener: () => void) {
  window.addEventListener(change, listener);
  return () => window.removeEventListener(change, listener);
}

export function useDeviceNames() {
  return useSyncExternalStore(subscribe, snapshot, () => empty);
}
