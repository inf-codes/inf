import type { Plugin } from "@inf.codes/plugin-sdk";
import { chatIdentity } from "../chat-renderer/disclosure";

// The bridge may switch groups without changing dispatch or any local IDs.
// Use the sidebar's identity, including a consensus from peers of older nodes.
export function inDeviceGroup(
  Component: Plugin["Component"],
): Plugin["Component"] {
  return function DeviceGroup(props) {
    const { state } = props;
    const { scope } = chatIdentity(state, state.local ?? "", undefined);
    return <Component key={scope} {...props} />;
  };
}
