import { errorMessage, type Network, useCore } from "@inf.codes/ui-runtime";
import { useState } from "react";

export function ComputerList() {
  const { local, selectNode, selected } = useCore();
  const [network, setNetwork] = useState<Network>();
  const [error, setError] = useState("");
  async function load() {
    try {
      setError("");
      setNetwork(await local<Network>("network.list", {}));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  return (
    <section>
      <button type="button" onClick={load}>
        Refresh computers
      </button>
      {network?.peers
        .filter((peer) => peer.role === "node")
        .map((peer) => (
          <button
            key={peer.deviceId}
            type="button"
            disabled={!peer.online}
            aria-pressed={selected === peer.deviceId}
            onClick={() =>
              selectNode(peer.deviceId).catch((e) => setError(errorMessage(e)))
            }
          >
            {peer.displayName || peer.deviceId}
          </button>
        ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
