import type { BarPlacement } from "../../../apps/mobile/layout";
import type { Transport } from "./client";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    __infLayout?: (bar: BarPlacement) => void;
    __infReply?: (reply: {
      id: number;
      result?: unknown;
      error?: string;
    }) => void;
  }
}
// UIKit can move the bar or the division without changing window.innerWidth.
// Invalidate collision boundaries even when the popup trigger stayed still.
function placeBar(bar: BarPlacement) {
  const { dataset, style } = document.documentElement;
  const edge = bar.edge === "none" ? undefined : bar.edge;
  let changed = dataset.verticalBar !== edge;
  if (edge) dataset.verticalBar = edge;
  else delete dataset.verticalBar;
  for (const key of [
    "inset",
    "offset",
    "width",
    "top",
    "bottom",
    "division",
    "gap",
  ] as const) {
    const name = `--bar-${key}`;
    const value = bar.edge === "none" ? undefined : bar[key];
    const next = value === undefined ? "" : `${value}px`;
    if (style.getPropertyValue(name) === next) continue;
    style.setProperty(name, next);
    changed = true;
  }
  if (changed) window.dispatchEvent(new Event("resize"));
}

export function mobileTransport(): Transport {
  window.__infLayout = placeBar;
  let seq = 0;
  const pending = new Map<
    number,
    (reply: { result?: unknown; error?: string }) => void
  >();
  window.__infReply = (reply) => pending.get(reply.id)?.(reply);
  return (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(
          Error("Connection timed out. Check the destination before retrying."),
        );
      }, 30000);
      pending.set(id, ({ result, error }) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (error) reject(Error(error));
        else resolve(result);
      });
      window.ReactNativeWebView?.postMessage(
        JSON.stringify({ id, method, params }),
      );
    });
}
