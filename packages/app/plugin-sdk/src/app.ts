import type { ComponentType } from "react";
import type { Json } from "./state";

export interface AppProps {
  local: string | null;
  nodes: readonly { id: string; online: boolean; revision: number | null }[];
  call(
    plugin: string,
    method: string,
    payload?: Json,
    target?: string,
  ): Promise<Json>;
}

export function defineApp(app: ComponentType<AppProps>) {
  return app;
}
