import { type Network, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

export function useNetwork(active: boolean) {
  const { local } = useCore();
  const [network, setNetwork] = useState<Network>();
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await local<Network>("network.list", {});
        if (!cancelled) setNetwork(next);
      } catch {
        if (!cancelled) setNetwork(undefined);
      } finally {
        if (!cancelled) timer = setTimeout(read, 3000);
      }
    }
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, local]);
  return network;
}
