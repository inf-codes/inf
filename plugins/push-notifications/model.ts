import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/state";

export const pluginId = "push-notifications";
export const levels = ["inherit", "all", "input-only", "muted"] as const;
export type Level = (typeof levels)[number];
export type Channel = "desktop" | "web" | "mobile";
const kinds = [
  "finished",
  "error",
  "question",
  "permission",
  "secret",
  "custom",
  "test",
] as const;

export interface Notice {
  id: string;
  chatId: string | null;
  channels: Channel[];
  kind: (typeof kinds)[number];
  title?: string;
  body?: string;
}

export interface Settings {
  desktopEnabled: boolean;
  webEnabled: boolean;
  mobileEnabled: boolean;
  activeDeviceFirst: boolean;
  defaultLevel: Exclude<Level, "inherit">;
  childLevel: Level;
}

export function isLevel(value: unknown): value is Level {
  return levels.some((level) => value === level);
}

export function settings(data: Json | undefined): Settings | null {
  if (!isObject(data) || !isObject(data.settings)) return null;
  const {
    desktopEnabled,
    webEnabled,
    mobileEnabled,
    activeDeviceFirst,
    defaultLevel,
    childLevel,
  } = data.settings;
  if (
    typeof desktopEnabled !== "boolean" ||
    typeof webEnabled !== "boolean" ||
    typeof mobileEnabled !== "boolean" ||
    typeof activeDeviceFirst !== "boolean" ||
    !isLevel(defaultLevel) ||
    defaultLevel === "inherit" ||
    !isLevel(childLevel)
  )
    return null;
  return {
    desktopEnabled,
    webEnabled,
    mobileEnabled,
    activeDeviceFirst,
    defaultLevel,
    childLevel,
  };
}

export function notices(data: Json | undefined): Notice[] {
  if (!isObject(data) || !Array.isArray(data.events)) return [];
  return data.events.slice(-64).flatMap((row): Notice[] => {
    if (!isObject(row)) return [];
    const { id, chatId, channels, title, body } = row;
    const kind = kinds.find((k) => k === row.kind);
    if (
      !kind ||
      typeof id !== "string" ||
      !/^[0-9a-f]{32}$/.test(id) ||
      !(chatId === null || (typeof chatId === "string" && chatId.length > 0)) ||
      !Array.isArray(channels) ||
      !channels.every((v) => v === "mobile" || v === "desktop" || v === "web")
    )
      return [];
    if (kind !== "custom") return [{ id, chatId, channels, kind }];
    if (typeof title !== "string" || !title.trim() || title.length > 160)
      return [];
    return [
      {
        id,
        chatId,
        channels,
        kind,
        title,
        body: typeof body === "string" ? body.slice(0, 360) : "",
      },
    ];
  });
}

export function canOpen(chats: Json | undefined, id: string) {
  return (
    Array.isArray(chats) &&
    chats.some(
      (chat) => isObject(chat) && chat.id === id && chat.archived !== true,
    )
  );
}

export function messageError(reason: unknown) {
  return reason === "outcome_unknown" ||
    (reason instanceof Error && reason.message === "outcome_unknown")
    ? "uncertain"
    : "failed";
}

// Keep the baseline per owner. The first snapshot after a reconnect is state,
// not an inbox replay. Pending rows can still gain a channel after this frame.
export class Inbox {
  private rows = new Map<string, { sent: boolean; read: boolean }>();
  private connected = false;

  update(events: Notice[], channel: Channel, visible: string | null) {
    const next = new Map<string, { sent: boolean; read: boolean }>();
    const show: Notice[] = [];
    const read: string[] = [];
    const close: string[] = [];
    for (const event of events) {
      const row = this.rows.get(event.id) ?? { sent: false, read: false };
      if (visible && event.chatId === visible && !row.read) {
        row.read = true;
        read.push(event.id);
        close.push(event.id);
      }
      if (!row.sent && event.channels.includes(channel)) {
        row.sent = true;
        if (this.connected && !row.read) show.push(event);
      }
      next.set(event.id, row);
    }
    for (const id of this.rows.keys()) if (!next.has(id)) close.push(id);
    this.rows = next;
    this.connected = true;
    return { show, read, close };
  }

  current(id: string) {
    const row = this.rows.get(id);
    return !!row?.sent && !row.read;
  }
}
