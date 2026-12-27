import { useSyncExternalStore } from "react";

const preference = "inf.codes.chat-list.confirm-delete";

export function createConfirmationStore(browser?: {
  readonly localStorage: Pick<Storage, "getItem" | "setItem">;
}) {
  function read() {
    try {
      return browser?.localStorage.getItem(preference) !== "false";
    } catch {
      return true;
    }
  }

  let current = read();
  const listeners = new Set<() => void>();

  function publish(value: boolean) {
    if (current === value) return;
    current = value;
    for (const listener of listeners) listener();
  }

  function set(value: boolean) {
    try {
      browser?.localStorage.setItem(preference, String(value));
    } catch {
      // Storage-restricted webviews keep this choice until the window closes.
    }
    publish(value);
  }

  return {
    get: () => current,
    set,
    sync(event: Pick<StorageEvent, "key">) {
      if (event.key === preference || event.key === null) publish(read());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const confirmation = createConfirmationStore(
  typeof window !== "undefined" ? window : undefined,
);
if (typeof window !== "undefined")
  window.addEventListener("storage", confirmation.sync);

export function useDeleteConfirmation() {
  return useSyncExternalStore(
    confirmation.subscribe,
    confirmation.get,
    () => true,
  );
}
