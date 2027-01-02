// Views never receive private account or membership IDs.
export type Appearance = {
  shape: string;
  color: string;
  eyes: string;
  eyewear: string;
  accessories: string[];
  character?: string;
};
export type Dot = {
  id: string;
  name: string;
  room: string;
  paused: boolean;
  appearance?: Appearance;
};
export type Directory = { owner: string; dots: Dot[] };
export type Address = { owner: string; dot: string; room: string };
export type Entry = { id: string; mine: boolean; text: string; at: number };
export type Signal =
  | { action: "start"; offer: string }
  | { action: "stop" | "attach"; call: string };
export type OfferAnswer = { answer: string; call: string; attach: boolean };
export type Operation =
  | { op: "directory" }
  | (Address &
      (
        | { op: "history" }
        | { op: "connector"; pairing: string }
        | { op: "send"; request: string; text: string }
        | ({ op: "voice" } & Signal)
      ));
export type Status = {
  revision: number;
  secretRevision: number;
  needsAccount?: boolean;
  token: boolean;
  voice: boolean;
  connector?: boolean;
  mcp?: number;
  control: number;
  connection: number;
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
export function ticket(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{43}$/.test(value);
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
export function callId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:rtc|live)_[a-zA-Z0-9_.~-]{1,256}$/.test(value)
  );
}
export function audioSdp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 60000 ||
    !/^v=0\r?\n/.test(value) ||
    /[^\x20-\x7e\r\n]/.test(value)
  )
    return false;
  const media = value.split(/\r?\n/).filter((line) => line.startsWith("m="));
  return (
    media.length === 2 &&
    media.some((line) => line.startsWith("m=audio ")) &&
    media.some(
      (line) =>
        line.startsWith("m=application ") &&
        line.includes("webrtc-datachannel"),
    )
  );
}
function label(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{N} ._#-]{1,64}$/u.test(value);
}
// Only retain display attributes. Model data, profile URLs and other service
// metadata are neither sent to the view nor used as markup or CSS.
export function appearance(value: unknown): Appearance | undefined {
  if (!record(value) || !label(value.shape) || !label(value.color)) return;
  const { hereCharacter, sourceCharacter } = value;
  const character = [
    value.character,
    record(hereCharacter) && hereCharacter.name,
    record(sourceCharacter) && sourceCharacter.name,
    value.studioShape,
  ].find(label);
  return {
    shape: value.shape,
    color: value.color,
    eyes: label(value.eyes) ? value.eyes : "",
    eyewear: label(value.eyewear) ? value.eyewear : "",
    accessories: Array.isArray(value.accessories)
      ? value.accessories.filter(label).slice(0, 12)
      : [],
    ...(character && { character }),
  };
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
  if (value.op === "connector")
    return Object.keys(value).length === 5 && ticket(value.pairing);
  if (Object.keys(value).length !== 6) return false;
  if (value.op === "voice")
    return value.action === "start"
      ? audioSdp(value.offer)
      : (value.action === "attach" || value.action === "stop") &&
          callId(value.call);
  return (
    value.op === "send" &&
    uuid(value.request) &&
    typeof value.text === "string" &&
    !!value.text.trim() &&
    value.text.length <= 10000
  );
}

export type SignInPrompt =
  | { mode: "browser"; expiresAt: number }
  | { mode: "device"; code: string; expiresAt: number };
export type SignIn = { id: string; prompt: SignInPrompt };
export type SignInResult = SignIn | { pending: true } | { connected: Status };
