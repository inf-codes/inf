import { useLayoutEffect, useState } from "react";
import type { Status } from "../protocol";

// Core persists the grant on the selected account and room. Only its revision
// crosses the bridge. Abort work on revocation, navigation or a new connection.
export function useGrant(data: Status, bus: EventTarget) {
  const revision = data.voice ? data.control : 0;
  const [active, set] = useState<{ revision: number; signal: AbortSignal }>();
  useLayoutEffect(() => {
    if (!revision) return;
    const controller = new AbortController();
    const revoke = () => controller.abort();
    set({ revision, signal: controller.signal });
    bus.addEventListener("revoke", revoke);
    return () => {
      bus.removeEventListener("revoke", revoke);
      revoke();
    };
  }, [bus, revision]);
  return active?.revision === revision && !active.signal.aborted
    ? active.signal
    : undefined;
}
