import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import type { AndroidCommand, AndroidUpdate } from "./updates";

export type { AndroidCommand, AndroidUpdate } from "./updates";

// Android's WebMessageListener reports only the origin. Other WebViews
// report the full URL of the inline document, optionally with a fragment.
const messageOrigin = "https://mobile.inf.invalid";
export const appOrigin = `${messageOrigin}/`;
export const channelMarker = "__INF_CODES_WEBVIEW_CHANNEL__";
export const localeMarker = "__INF_CODES_SYSTEM_LOCALE__";

export type BarPlacement =
  | { edge: "none" }
  | {
      edge: "left" | "right";
      inset: number;
      top: number;
      bottom: number;
      offset: number;
      width: number;
      division?: number;
      gap?: number;
    };

export type Theme = "light" | "dark" | "oled";

export interface BrowserOffer {
  ticket: string;
  scope: string;
  revision: number;
  writer: string;
}

function offerOf(value: unknown): BrowserOffer | undefined {
  if (!record(value) || Object.keys(value).length !== 4) return;
  const { ticket, scope, revision, writer } = value;
  if (
    typeof ticket === "string" &&
    /^open:[0-9a-f]{32}$/.test(ticket) &&
    typeof scope === "string" &&
    /^[0-9a-f]{64}$/.test(scope) &&
    typeof revision === "number" &&
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    typeof writer === "string" &&
    writer.length <= 32
  )
    return { ticket, scope, revision, writer };
}

export function browserOffer(view: NetworkView, target: string) {
  const node = view.nodes[target];
  if (view.local !== null || !view.phoneId || !node?.online || !node.snapshot)
    return;
  const { browser, settings, plugins, node: identity } = node.snapshot.plugins;
  const entry = record(plugins) && plugins.browser;
  if (
    !record(identity) ||
    identity.id !== target ||
    !record(browser) ||
    browser.proxyVersion !== 1 ||
    !record(settings) ||
    !record(entry) ||
    entry.status !== "enabled" ||
    entry.digest !== null
  )
    return;
  return offerOf({
    ticket: browser.open,
    scope: settings.scope,
    revision: entry.revision,
    writer: entry.writer,
  });
}

// Keep this independent of the platform URL polyfill. The native relay
// parses the URL again and the computer independently checks the origin.
export function localSiteUrl(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    /[\p{Cc}\\\s]/u.test(value)
  )
    return false;
  const match =
    /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::([1-9]\d{0,4}))?\/(?!\/)/.exec(
      value,
    );
  return !!match && (!match[1] || Number(match[1]) <= 65535);
}

export type PageMessage =
  | { type: "ready" }
  | { type: "update"; command: AndroidCommand }
  | { type: "settings" }
  | { type: "appearance"; theme: Theme; frame?: string; locale: "en" | "ru" }
  | {
      type: "openLocalSite";
      id: number;
      target: string;
      url: string;
      offer: BrowserOffer;
    }
  | { type: "cancelLocalSite"; id: number }
  | { type: "dispatch"; id: number; target: string; action: Action };

export type Reply = { Ok: Json } | { Err: string };
export type ShellMessage =
  | { type: "update"; state: AndroidUpdate }
  | { type: "notification"; nodeId: string; chatId: string }
  | { type: "bar"; placement: BarPlacement }
  | { type: "view"; view: NetworkView }
  | { type: "response"; id: number; result: Reply };

export function localPage(url: string) {
  return url === appOrigin || url.startsWith(`${appOrigin}#`);
}

// The native shell handles new-window links as well as ordinary clicks.
// Never hand an app scheme, local document or credentials to Linking.
export function externalWebLink(raw: string) {
  if (
    !/^https?:\/\/[^/\\@?#\s]+(?:[/?#]|$)/i.test(raw) ||
    /[\p{Cc}\\]/u.test(raw)
  )
    return false;
  try {
    const url = new URL(raw);
    return !!url.hostname && url.origin !== new URL(appOrigin).origin;
  } catch {
    return false;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

function readUpdate(value: unknown): AndroidCommand | null {
  if (!record(value)) return null;
  const { operation, version, enabled } = value;
  const count = Object.keys(value).length;
  if (operation === "check" && count === 1) return { operation };
  if (count !== 2) return null;
  if (operation === "automatic" && typeof enabled === "boolean")
    return { operation, enabled };
  if (
    (operation === "download" ||
      operation === "install" ||
      operation === "settings") &&
    typeof version === "string" &&
    /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version)
  )
    return { operation, version };
  return null;
}

// A sandboxed extension can encounter a native message handler on some
// WebViews. Authorize the main document *and* its private per-mount channel.
// Construct each command explicitly. The page never controls native sessions.
export function readMessage(
  raw: string,
  url: string,
  channel: string,
): PageMessage | null {
  if (!channel || raw.length > 1_100_000) return null;
  if (url !== messageOrigin && !localPage(url)) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record(value) || value.channel !== channel) return null;
  const { type, id, target, action, theme, locale } = value;
  const request = typeof id === "number" && Number.isSafeInteger(id) && id > 0;
  const owner =
    typeof target === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(target);
  switch (type) {
    case "openLocalSite": {
      const offer = offerOf(value.offer);
      return request &&
        owner &&
        offer &&
        Object.keys(value).length === 6 &&
        localSiteUrl(value.url)
        ? { type, id, target, url: value.url, offer }
        : null;
    }
    case "cancelLocalSite":
      return request && Object.keys(value).length === 3 ? { type, id } : null;
    case "update": {
      if (Object.keys(value).length !== 3) return null;
      const command = readUpdate(value.command);
      return command ? { type, command } : null;
    }
    case "ready":
    case "settings":
      return { type };
    case "appearance": {
      const { frame } = value;
      if (
        frame !== undefined &&
        (typeof frame !== "string" || !/^#[a-f0-9]{6}$/i.test(frame))
      )
        return null;
      return (theme === "light" || theme === "dark" || theme === "oled") &&
        (locale === "en" || locale === "ru")
        ? { type, theme, locale, ...(frame && { frame }) }
        : null;
    }
    case "dispatch":
      if (
        !request ||
        !owner ||
        !record(action) ||
        typeof action.plugin !== "string" ||
        typeof action.action !== "string" ||
        (action.plugin === "browser" &&
          (action.action !== "preview" ||
            typeof action.payload !== "string" ||
            !/^[0-9a-f]{32}$/.test(action.payload))) ||
        (action.plugin === "push-notifications" &&
          [
            "subscription",
            "subscribe",
            "unsubscribe",
            "list",
            "add",
            "remove",
          ].includes(action.action))
      )
        return null;
      return {
        type,
        id,
        target,
        action: {
          plugin: action.plugin,
          action: action.action,
          payload: action.payload as Json | undefined,
        },
      };
    default:
      return null;
  }
}

// JSON.parse treats "__proto__" as ordinary data. Never concatenate untrusted
// message or plugin text directly into an executable JavaScript expression.
export function scriptFor(message: ShellMessage) {
  const serialized = JSON.stringify(JSON.stringify(message));
  return `window.__infReceive?.(JSON.parse(${serialized}));true;`;
}
