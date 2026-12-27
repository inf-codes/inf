import {
  type Dispatch,
  mergeState,
  type NetworkView,
  type Plugin,
  PluginHost,
} from "@s5/plugin-sdk";
import { useMemo } from "react";

interface Props {
  plugins: readonly Plugin[];
  view: NetworkView;
  dispatch: Dispatch;
}

export function App({ plugins, view, dispatch }: Props) {
  const state = useMemo(() => mergeState(view), [view]);
  return <PluginHost plugins={plugins} state={state} dispatch={dispatch} />;
}
