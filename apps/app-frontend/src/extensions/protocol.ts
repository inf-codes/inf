import type { Json } from "@inf.codes/plugin-sdk";
import type { AppProps } from "@inf.codes/plugin-sdk/app";

export type ViewProps = Omit<AppProps, "Slot" | "saveSettings" | "call"> & {
  theme: string;
  colors?: Record<string, string>;
};

export interface Position {
  name: string;
  top: number;
  left: number;
  width: number;
}

export type Request =
  | {
      type: "call";
      plugin: string;
      method: string;
      payload: Json;
      target?: string;
    }
  | { type: "save"; settings: Record<string, Json> };

export type FromHost =
  | { type: "state"; props: ViewProps }
  | { type: "result"; id: number; ok: boolean; value: Json }
  | { type: "size"; name: string; height: number };

export interface Boot {
  code: string;
  css: string;
  props: ViewProps;
}
