export const pluginId = "inf.push-notifications";
export const appName = "inf.codes";
export const channels = { web: 1, desktop: 2, mobile: 4 } as const;
export type Channel = keyof typeof channels;
export const levels = {
  all: "All activity",
  "input-only": "Needs input only",
  muted: "Muted",
};
export type Level = keyof typeof levels;
export type Choice = Level | "inherit";
export interface Preferences {
  revision: number;
  webEnabled: boolean;
  desktopEnabled: boolean;
  mobileEnabled: boolean;
  activeDeviceFirst: boolean;
  defaultLevel: Level;
  childLevel: Choice;
}
export interface Status {
  settings: Preferences;
  own: Choice;
  devices: { id: string; registeredAt: number; current: number }[];
  unread: { id: string; chatId: string; kind: Kind }[];
  lastPush: "accepted" | "failed" | null;
}
export const bodies = {
  input: "An agent needs your input.",
  error: "An agent stopped with an error.",
  finished: "An agent finished a turn.",
  update: "A chat has an update.",
  test: "Notifications are working on this device.",
};
export type Kind = keyof typeof bodies;
export type Target = { id: string; nodeId: string; chatId: string };
export type Notice = Target & { kind: Kind };
export type Sync = {
  notices: Notice[];
  dismissed: string[];
  now: number;
  next: number;
};
export function message({ id, nodeId, chatId, kind }: Notice) {
  return { id, nodeId, chatId, title: appName, body: bodies[kind] };
}

export function accepts(
  settings: Preferences,
  own: Choice,
  delegated: boolean,
  kind: Kind,
) {
  if (kind === "test") return true;
  const level =
    own !== "inherit"
      ? own
      : delegated && settings.childLevel !== "inherit"
        ? settings.childLevel
        : settings.defaultLevel;
  return (
    level === "all" ||
    (level === "input-only" && (kind === "input" || kind === "error"))
  );
}

export function enabled(settings: Preferences) {
  return (
    (settings.webEnabled ? channels.web : 0) |
    (settings.desktopEnabled ? channels.desktop : 0) |
    (settings.mobileEnabled ? channels.mobile : 0)
  );
}

export const handoffMs = 90_000;
export const receiptMs = 5_000;
export const day = 86_400_000;
export type Routing = { due: number; first: number; ack: number | null };
export function releaseAt(row: Routing, channel: Channel) {
  if (!row.first || (row.first & channels[channel]) !== 0) return row.due;
  return row.due + (row.ack === null ? receiptMs : handoffMs);
}
