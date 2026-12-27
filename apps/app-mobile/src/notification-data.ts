import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/state";
import {
  notices,
  pluginId,
  settings,
} from "../../../plugins/push-notifications/model";

export type Locale = "ru" | "en";
export interface Address {
  id: string;
  nodeId: string;
  chatId: string | null;
  subscriptionId: string;
}
export interface NotificationData extends Address {
  type: "inf.codes.notification" | "inf.codes.dismiss";
}
const identifier = /^[a-f0-9]{32}$/;

export function notificationData(input: unknown): NotificationData | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const { type, nodeId, chatId, id, subscriptionId } = input as Record<
    string,
    unknown
  >;
  if (
    (type !== "inf.codes.notification" && type !== "inf.codes.dismiss") ||
    typeof nodeId !== "string" ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(nodeId) ||
    typeof id !== "string" ||
    !identifier.test(id) ||
    typeof subscriptionId !== "string" ||
    !identifier.test(subscriptionId) ||
    !(
      chatId === null ||
      (typeof chatId === "string" && chatId.length > 0 && chatId.length <= 256)
    )
  )
    return;
  return { type, nodeId, chatId, id, subscriptionId };
}

export function backgroundData(data: Record<string, unknown>) {
  // Android wraps Expo data in a JSON string. APNs can put it under body.
  const raw = data.dataString ?? data.body ?? data;
  try {
    return notificationData(typeof raw === "string" ? JSON.parse(raw) : raw);
  } catch {
    return;
  }
}

export function sameNotice(a: Address, b: Address) {
  return (
    a.id === b.id &&
    a.nodeId === b.nodeId &&
    a.subscriptionId === b.subscriptionId &&
    a.chatId === b.chatId
  );
}

export function owner(plugins: Readonly<Record<string, Json>>) {
  const installation = isObject(plugins.plugins) && plugins.plugins[pluginId];
  const value = plugins[pluginId];
  const config = settings(value);
  if (
    !config ||
    !isObject(installation) ||
    installation.status !== "enabled" ||
    installation.digest !== null
  )
    return;
  return { config, events: notices(value), chats: plugins.chats };
}

export function registration(value: unknown) {
  if (!value || typeof value !== "object") return;
  const { id, remote } = value as Record<string, unknown>;
  if (
    typeof id === "string" &&
    identifier.test(id) &&
    typeof remote === "boolean"
  )
    return { id, remote };
}
