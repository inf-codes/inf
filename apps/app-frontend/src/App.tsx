import {
  type Dispatch,
  type Installation,
  mergeState,
  type NetworkView,
  type Plugin,
  PluginHost,
} from "@inf.codes/plugin-sdk";
import { useMemo } from "react";

interface Props {
  plugins: readonly Plugin[];
  view: NetworkView;
  dispatch: Dispatch;
  extension?: Plugin["Component"];
  official?: readonly Installation[];
}

export function App({ plugins, view, dispatch, extension, official }: Props) {
  const state = useMemo(() => mergeState(view, official), [view, official]);
  const active = useMemo(() => {
    const list = plugins.filter(
      ({ id, optional }) =>
        !optional || state.catalog.get(id)?.status === "enabled",
    );
    if (extension) {
      for (const { manifest, status, digest } of state.catalog.values()) {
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
  }, [plugins, state.catalog, extension]);
  return <PluginHost plugins={active} state={state} dispatch={dispatch} />;
}
