function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function structured(
  limit: number,
  check: (data: Record<string, unknown>) => boolean,
) {
  return (value: string) => {
    if (value.length > limit) return false;
    try {
      const data: unknown = JSON.parse(value);
      return object(data) && check(data);
    } catch {
      return false;
    }
  };
}

function buttons(value: unknown) {
  // A launcher may use a plugin ID, an owner/item ID or an owner/label.
  return (
    Array.isArray(value) &&
    value.length <= 128 &&
    new Set(value).size === value.length &&
    value.every(
      (id) =>
        typeof id === "string" &&
        id.length <= 192 &&
        /^\w[\w.-]*(?:\/[\p{L}\p{N}_][\p{L}\p{N}_. -]*)?$/u.test(id),
    )
  );
}

const flag = (value: string) => value === "true" || value === "false";

// Use only on a validated value. Preserve the selected model for clients
// whose preference validator only knows the original Whisper languages.
export function legacyVoiceModel(value: string) {
  const { model, language } = JSON.parse(value);
  return ["auto", "ru", "en"].includes(language)
    ? value
    : JSON.stringify({ model, language: "auto" });
}

// Only these UI settings are shared. Never accept arbitrary browser storage
// or node-specific keys from a paired device.
const allowed: Record<string, (value: string) => boolean> = {
  // The QuickJS server has no Intl. Accept language, script, region and
  // variant subtags without coupling this list to the installed views.
  "inf.codes.locale": (value) =>
    value === "system" ||
    (value.length <= 128 &&
      /^(?:[a-z]{2,3}|[a-z]{5,8})(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2}|-\d{3})?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*$/.test(
        value,
      )),
  "inf.codes.theme": (value) =>
    ["system", "dark", "light", "oled"].includes(value) ||
    /^custom-[a-f0-9]{32}$/.test(value),
  "inf.codes.codeScheme": (value) =>
    [
      "auto",
      "github-light-high-contrast",
      "light-plus",
      "gruvbox-light-hard",
      "github-dark-high-contrast",
      "dark-plus",
      "dracula",
    ].includes(value),
  "inf.codes.chat-list.confirm-delete": flag,
  "inf.chat-list.grouping": (value) =>
    value === "project" || value === "recent" || value === "active",
  "inf.chat-list.waiting-first": flag,
  "inf.workbench.rail.v1": structured(
    65536,
    (data) =>
      Object.keys(data).length === 2 &&
      buttons(data.order) &&
      buttons(data.hidden),
  ),
  "inf.workbench.sidebar-width": (value) =>
    value === "auto" ||
    (/^\d{3}$/.test(value) && Number(value) >= 224 && Number(value) <= 480),
  "inf.workbench.right-width": (value) =>
    value === "auto" || (/^[1-9]\d{2,4}$/.test(value) && Number(value) >= 320),
  "inf.codes.voice": (value) => ["off", "codex", "local"].includes(value),
  "inf.codes.voice.model": structured(
    256,
    ({ model, language, ...extra }) =>
      Object.keys(extra).length === 0 &&
      typeof language === "string" &&
      ["auto", "ru", "en", "uk", "es", "it", "pt", "fr", "de"].includes(
        language,
      ) &&
      (model === undefined ||
        (typeof model === "string" &&
          /^[a-z0-9][a-z0-9.-]{0,95}$/.test(model))),
  ),
  "inf.codes.automatic-updates": flag,
};

export const preferenceKeys = Object.freeze(Object.keys(allowed));
export function validPreference(key: string, value: unknown): value is string {
  return (
    typeof value === "string" &&
    Object.hasOwn(allowed, key) &&
    allowed[key](value)
  );
}

// Null is a reset instruction, never a stored setting.
export function validPreferences(
  input: unknown,
  patch?: false,
): input is Record<string, string>;
export function validPreferences(
  input: unknown,
  patch: true,
): input is Record<string, string | null>;
export function validPreferences(input: unknown, patch = false) {
  return (
    object(input) &&
    Object.keys(input).length <= preferenceKeys.length &&
    Object.entries(input).every(([key, value]) =>
      patch && value === null
        ? Object.hasOwn(allowed, key)
        : validPreference(key, value),
    )
  );
}
