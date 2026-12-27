import type { ComponentType } from "react";
import type { Json } from "./state";

export interface AppProps {
  /** Renders contributions targeting "<this-plugin-id>.<name>". */
  Slot: ComponentType<{ name: string }>;
  local: string | null;
  locale: "ru" | "en";
  /** Present only when this app is rendering a registered settings page. */
  page?: string;
  settings: Readonly<Record<string, Json>>;
  saveSettings(preferences: Record<string, Json>): Promise<void>;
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
