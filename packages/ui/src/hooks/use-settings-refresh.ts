"use client";

import { useCallback, useEffect, useEffectEvent, useRef } from "react";

// Keep one read in flight per active settings source. A stream of unrelated
// chat events should neither starve a refresh nor produce a queue of calls.
export function useSettingsRefresh<T>({
  enabled,
  cursor,
  read,
  onData,
  onError,
  interval,
}: {
  enabled: boolean;
  cursor?: number;
  /** A change of reader invalidates the previous source's pending response. */
  read: () => Promise<T>;
  onData: (data: T) => void;
  onError: (reason: unknown) => void;
  /** Only needed for a computer whose event cursor isn't being watched. */
  interval?: number;
}) {
  const receive = useEffectEvent(onData);
  const fail = useEffectEvent(onError);
  const schedule = useRef<(immediate?: boolean) => void>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    let reading = false;
    let pending = false;
    let outdated = false;
    async function run() {
      timer = undefined;
      if (document.hidden) return;
      reading = true;
      pending = outdated = false;
      try {
        const data = await read();
        if (active && !outdated) receive(data);
      } catch (reason) {
        if (active && !outdated) fail(reason);
      } finally {
        reading = false;
        if (active && pending) request(outdated);
      }
    }
    function request(immediate = false) {
      if (reading) {
        pending = true;
        outdated ||= immediate;
        return;
      }
      if (!immediate && timer !== undefined) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(run, immediate ? 0 : 500);
    }
    const wake = () => request(true);
    schedule.current = request;
    wake();
    const poll = interval ? window.setInterval(request, interval) : undefined;
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      active = false;
      schedule.current = undefined;
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled, read, interval]);
  useEffect(() => schedule.current?.(), [cursor]);
  return useCallback(() => schedule.current?.(true), []);
}
