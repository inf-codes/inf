import {
  type Dispatch,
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
}

export function App({ plugins, view, dispatch }: Props) {
  const state = useMemo(() => mergeState(view), [view]);
  return <PluginHost plugins={plugins} state={state} dispatch={dispatch} />;
}
