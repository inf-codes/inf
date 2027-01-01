// The settings view never receives private account or membership IDs.
export type Dot = { id: string; name: string; room: string; paused: boolean };
export type Directory = { owner: string; dots: Dot[] };
export type Address = { owner: string; dot: string; room: string };
export type Entry = { id: string; mine: boolean; text: string; at: number };
export type Operation =
  | { op: "directory" }
  | (Address &
      (
        | { op: "history" }
        | { op: "send"; request: string; text: string }
        | { op: "wait"; request: string; after: string }
      ));
export type Status = {
  revision: number;
  secretRevision: number;
  needsAccount?: boolean;
  token: boolean;
  loaded: boolean;
  selected: string;
  dots: Omit<Dot, "room">[];
};

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_~-]{1,192}$/.test(value);
}
export function uuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      value,
    )
  );
}
export function roomId(value: unknown): value is string {
  return (
    uuid(value) || (typeof value === "string" && /^[a-f0-9]{32}$/i.test(value))
  );
}
export function isDirectory(value: unknown): value is Directory {
  if (
    !record(value) ||
    !identifier(value.owner) ||
    !Array.isArray(value.dots) ||
    value.dots.length > 100
  )
    return false;
  const ids = new Set<string>();
  const rooms = new Set<string>();
  for (const dot of value.dots) {
    if (
      !record(dot) ||
      !identifier(dot.id) ||
      ids.has(dot.id) ||
      !roomId(dot.room) ||
      rooms.has(dot.room) ||
      typeof dot.name !== "string" ||
      !dot.name.trim() ||
      dot.name.length > 128 ||
      typeof dot.paused !== "boolean"
    )
      return false;
    ids.add(dot.id);
    rooms.add(dot.room);
  }
  return true;
}
export function isEntry(item: unknown): item is Entry {
  return (
    record(item) &&
    identifier(item.id) &&
    typeof item.mine === "boolean" &&
    typeof item.text === "string" &&
    !!item.text.trim() &&
    item.text.length <= 60000 &&
    typeof item.at === "number" &&
    Number.isSafeInteger(item.at) &&
    item.at >= 0 &&
    item.at <= 8640000000000000
  );
}
export function isOperation(value: unknown): value is Operation {
  if (!record(value)) return false;
  if (value.op === "directory") return Object.keys(value).length === 1;
  if (!identifier(value.owner) || !identifier(value.dot) || !roomId(value.room))
    return false;
  if (value.op === "history") return Object.keys(value).length === 4;
  if (Object.keys(value).length !== 6 || !uuid(value.request)) return false;
  return (
    (value.op === "send" &&
      typeof value.text === "string" &&
      !!value.text.trim() &&
      value.text.length <= 10000) ||
    (value.op === "wait" && identifier(value.after))
  );
}

export type SignInPrompt =
  | { mode: "browser"; expiresAt: number }
  | { mode: "device"; code: string; expiresAt: number };
export type SignIn = { id: string; prompt: SignInPrompt };
export type SignInResult = SignIn | { pending: true } | { connected: Status };
