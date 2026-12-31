import { errorMessage } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

// Keep a selection during a background refresh of the same resource. Never
// render the previous path or comparison after the request changes.
export function useRead<T>(
  load: (() => Promise<T>) | undefined,
  version: number,
) {
  const [result, set] = useState<{
    load: () => Promise<T>;
    version: number;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    if (!load) return;
    let live = true;
    load().then(
      (data) => {
        if (live) set({ load, version, data });
      },
      (reason) => {
        if (live) set({ load, version, error: errorMessage(reason) });
      },
    );
    return () => {
      live = false;
    };
  }, [load, version]);
  return result?.load === load
    ? { data: result?.data, error: result?.error }
    : {};
}
