import type { Json } from "./state";

export interface ServerApi {
  call(plugin: string, method: string, payload?: Json): Json;
}

export type Method = (api: ServerApi, payload: Json) => Json | Promise<Json>;

export function defineServer<T extends Record<string, Method>>(methods: T): T {
  return methods;
}
