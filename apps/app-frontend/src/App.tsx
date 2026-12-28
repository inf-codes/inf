import {
  type Dispatch,
  type Installation,
  mergeState,
  type NetworkView,
  type Plugin,
  PluginHost,
  type StateSource,
} from "@inf.codes/plugin-sdk";
import { useMemo, useSyncExternalStore } from "react";

interface Props {
  plugins: readonly Plugin[];
  view: NetworkView | StateSource;
  dispatch: Dispatch;
  extension?: Plugin["Component"];
  official?: readonly Installation[];
}

export function App({ plugins, view, dispatch, extension, official }: Props) {
  const state = useMemo<StateSource>(() => {
    if ("getSnapshot" in view) return view;
    const snapshot = mergeState(view, official);
    return { subscribe: () => () => {}, getSnapshot: () => snapshot };
  }, [view, official]);
  const read = () => state.getSnapshot().catalog;
  const catalog = useSyncExternalStore(state.subscribe, read, read);
  const active = useMemo(() => {
    const list = plugins.filter(
      ({ id, optional }) => !optional || catalog.get(id)?.status === "enabled",
    );
    if (extension) {
      for (const { manifest, status, digest } of catalog.values()) {
        if (
          status === "enabled" &&
          digest &&
          (manifest.slot || manifest.settings?.length) &&
          !plugins.some(({ id }) => id === manifest.id)
        ) {
          list.push({
            id: manifest.id,
            slot:
              manifest.slot === "root" &&
              plugins.some((p) => p.id === "workbench")
                ? "extensions"
                : (manifest.slot ?? "settings-only"),
            settings: manifest.settings?.map((page) => ({
              ...page,
              Component: extension,
            })),
            Component: extension,
          });
        }
      }
    }
    return list;
  }, [plugins, catalog, extension]);
  return <PluginHost plugins={active} state={state} dispatch={dispatch} />;
}
