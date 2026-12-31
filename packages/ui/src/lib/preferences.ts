// Copies of this module run inside independent view bundles. The workbench
// listens for edits and reports remote changes without echoing them back.
export function preferenceEdited(key: string, value: string) {
  window.dispatchEvent(
    new CustomEvent("inf.preferences.edited", { detail: { key, value } }),
  );
}

export function savePreference(key: string, value: string) {
  let cached = false;
  try {
    localStorage.setItem(key, value);
    cached = true;
  } catch {
    // A private WebView can still share this edit with Core and mounted views.
  }
  preferenceEdited(key, value);
  return cached;
}

export function onPreference(key: string, apply: (value: string) => void) {
  function receive(event: Event) {
    const detail = (event as CustomEvent).detail;
    if (detail?.key === key && typeof detail.value === "string")
      apply(detail.value);
  }
  function storage(event: StorageEvent) {
    if (event.key === key && event.newValue !== null) apply(event.newValue);
  }
  window.addEventListener("inf.preferences.edited", receive);
  window.addEventListener("inf.preferences.applied", receive);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener("inf.preferences.edited", receive);
    window.removeEventListener("inf.preferences.applied", receive);
    window.removeEventListener("storage", storage);
  };
}
