import type { useCore } from "@inf.codes/ui-runtime";

export type Query = ReturnType<typeof useCore>["query"];
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

export function codeOf(reason: unknown) {
  return isObject(reason) ? reason.code : reason;
}
