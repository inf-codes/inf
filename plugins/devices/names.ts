import { type Network, useCore } from "@inf.codes/ui-runtime";
import { useEffect } from "react";
import { publishDeviceNames } from "../../packages/ui-runtime/src/device-names";

export function ownerNames(network: Network) {
  const names = new Map<string, string>();
  for (const { deviceId, displayName } of [network, ...network.peers]) {
    if (displayName) names.set(deviceId, displayName);
  }
  publishDeviceNames(names);
}

export function useNameSync(network: Network | undefined) {
  const { local } = useCore();
  const host = network?.peers.find((peer) => peer.owner);
  // An older phone bridge only exposes role and fingerprint. If the owner
  // isn't marked, use a sole computer's own read-only directory.
  const nodes = network?.peers.filter((peer) => peer.role === "node") ?? [];
  const source =
    host ?? (network?.mobile && nodes.length === 1 ? nodes[0] : undefined);
  const scope = source?.fingerprint ?? network?.networkId;
  useEffect(() => {
    if (network && !network.owner) publishDeviceNames(new Map());
  }, [scope, network?.owner]);
  useEffect(() => {
    if (!network) return;
    if (network.owner) {
      ownerNames(network);
      return;
    }
    if (!source?.online) return;
    let live = true;
    void local<Record<string, string>>("network.call", {
      peer: source.deviceId,
      method: "network.names",
      params: {},
    })
      .then((reply) => {
        if (!live || !reply) return;
        const names = new Map<string, string>();
        for (const { deviceId } of [network, ...network.peers]) {
          if (
            Object.hasOwn(reply, deviceId) &&
            typeof reply[deviceId] === "string"
          )
            names.set(deviceId, reply[deviceId]);
        }
        publishDeviceNames(names);
      })
      .catch(() => {
        // Hosts without the optional name directory keep their stable IDs.
      });
    return () => {
      live = false;
    };
  }, [network, source, local]);
}
