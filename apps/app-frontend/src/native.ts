import type { Dispatch, Json, NetworkView } from "@inf.codes/plugin-sdk";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

export const dispatch: Dispatch = (target, action) =>
  invoke<Json>("dispatch", { target, action });

export async function connect(onView: (view: NetworkView) => void) {
  if (!isTauri()) {
    onView({ local: null, nodes: {} });
    return;
  }
  const onUpdate = new Channel<NetworkView>(onView);
  await invoke("subscribe", { onUpdate });
}
