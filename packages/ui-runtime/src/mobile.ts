import type { Transport } from "./client";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    __infReply?: (reply: {
      id: number;
      result?: unknown;
      error?: string;
    }) => void;
  }
}
export function mobileTransport(): Transport {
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
