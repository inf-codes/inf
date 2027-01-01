import {
  chatSelectionSlot,
  defineView,
  type Selection,
  useCore,
} from "@inf.codes/ui-runtime";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { AddProject } from "./add-project";
import { ChatList } from "./list";
import { Subchats } from "./subchats";

function OpenRepository(context: Selection) {
  const { state, plugin, selected, error } = useCore();
  const names = useDeviceNames();
  if (!state) return null;
  const close = () => context.closeRepository?.();
  return (
    <AddProject
      key={state.identity.nodeId}
      dispatch={plugin}
      nodeId={state.identity.nodeId}
      device={
        names.get(selected ?? state.identity.deviceId) ??
        selected ??
        state.identity.deviceId
      }
      local={
        selected === null &&
        typeof window !== "undefined" &&
        "__TAURI_INTERNALS__" in window
      }
      locked={false}
      online={!error}
      close={close}
      checkList={() => {
        close();
        context.openSidebar?.();
      }}
      created={(workspace) => {
        close();
        context.newChat?.(workspace.id);
      }}
    />
  );
}

export default defineView((ui) => {
  ui.slots.add("workbench.sidebar/v1", ChatList);
  // Clients before text selection bundled the two-slot Chat List. They
  // reject the entire update if it adds a third slot during replacement.
  if (chatSelectionSlot) ui.slots.add("workbench.header.actions/v1", Subchats);
  ui.slots.add("workbench.blank/v1", OpenRepository);
});
