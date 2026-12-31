import { expect, test } from "bun:test";
import type { Network } from "@inf.codes/ui-runtime";
import { invitationParams, localAddress } from "../invitations";

const lanAddress = "ws://192.168.1.5:38886/v1/lan";
const network: Network = {
  owner: true,
  configured: true,
  deviceId: "desktop",
  nodeId: "node",
  networkId: "network",
  peers: [],
  lanAddress,
};

test("LAN is an explicit choice for each phone, computer or server invitation", () => {
  for (const role of ["client", "node"] as const) {
    const deviceId = role === "client" ? "phone" : "laptop";
    expect(invitationParams(network, deviceId, role)).toEqual({
      deviceId,
      role,
    });
    expect(
      invitationParams(network, deviceId, role, localAddress(network)),
    ).toEqual({ deviceId, role, lan: true });
    expect(invitationParams(network, deviceId, role)).toEqual({
      deviceId,
      role,
    });
  }
});

test("only a configured desktop owner with an active listener can offer LAN", () => {
  for (const patch of [
    { configured: false },
    { owner: false },
    { mobile: true },
    { lanAddress: undefined },
    { lanAddress: "" },
  ]) {
    const unavailable = { ...network, ...patch };
    expect(localAddress(unavailable)).toBeUndefined();
    expect(() =>
      invitationParams(unavailable, "phone", "client", lanAddress),
    ).toThrow("LAN address changed");
  }
});

test("an IP change cannot turn a pending LAN choice into a normal invitation", () => {
  const moved = { ...network, lanAddress: "ws://192.168.1.6:38886/v1/lan" };
  expect(() => invitationParams(moved, "server", "node", lanAddress)).toThrow(
    "LAN address changed",
  );
  expect(invitationParams(moved, "server", "node", moved.lanAddress)).toEqual({
    deviceId: "server",
    role: "node",
    lan: true,
  });
});
