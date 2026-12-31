import type { Network } from "@inf.codes/ui-runtime";

export function localAddress(network: Network) {
  if (network.configured && network.owner && !network.mobile)
    return network.lanAddress || undefined;
}

export function invitationParams(
  network: Network,
  deviceId: string,
  role: Network["peers"][number]["role"],
  address?: string,
) {
  if (!address) return { deviceId, role };
  // Never silently fall back to a normal invitation after a LAN selection.
  if (address !== localAddress(network))
    throw new Error("The LAN address changed. Choose a connection again.");
  return { deviceId, role, lan: true };
}
