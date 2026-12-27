import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/rpc";

export const pluginId = "concurrency-limit";
export const maximum = 10_000;

export function isHostId(value: Json | undefined): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);
}

export function isLimit(input: Json | undefined): input is number {
  return (
    typeof input === "number" &&
    Number.isInteger(input) &&
    input >= 0 &&
    input <= maximum
  );
}

export function parseLimit(text: string) {
  const value = Number(text);
  if (/^\d+$/.test(text) && isLimit(value)) return value;
}

export function readSettings(value: Json | undefined) {
  if (!isObject(value)) return;
  const { globalLimit, hostOverrides, revision, writer, maxRunning } = value;
  if (
    (globalLimit !== null && !isLimit(globalLimit)) ||
    !Array.isArray(hostOverrides) ||
    hostOverrides.length > 256 ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof writer !== "string" ||
    (revision === 0 ? writer !== "" : !isHostId(writer)) ||
    !isLimit(maxRunning) ||
    !maxRunning
  )
    return;
  const overrides = new Map<string, number>();
  for (const row of hostOverrides) {
    if (
      !isObject(row) ||
      !isHostId(row.hostId) ||
      overrides.has(row.hostId) ||
      !isLimit(row.limit)
    )
      return;
    overrides.set(row.hostId, row.limit);
  }
  return { globalLimit, overrides, revision, writer, maxRunning };
}

export function change(hostId: string | undefined, limit: number | null): Json {
  return hostId === undefined ? { globalLimit: limit } : { hostId, limit };
}

export type Settings = NonNullable<ReturnType<typeof readSettings>>;
