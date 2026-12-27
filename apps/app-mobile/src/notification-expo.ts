import Constants from "expo-constants";
import {
  CryptoDigestAlgorithm,
  digestStringAsync,
  randomUUID,
} from "expo-crypto";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";
import { Linking, Platform } from "react-native";
import en from "../../../plugins/push-notifications/locales/en.json";
import ru from "../../../plugins/push-notifications/locales/ru.json";
import {
  backgroundData,
  type NotificationData,
  notificationData,
  registration,
  sameNotice,
} from "./notification-data";
import type { Driver, PhoneNotifications } from "./notifications";

const config = Constants.expoConfig?.extra;
const projectId = config?.eas?.projectId;
const remote =
  typeof projectId === "string" &&
  projectId.length > 0 &&
  (Platform.OS === "ios" || config?.androidNotifications === true);
const task = "inf.codes.notification.dismiss";
const channelId = "chats";

async function clear(match: (item: NotificationData) => boolean) {
  const presented = await Notifications.getPresentedNotificationsAsync();
  await Promise.all(
    presented.flatMap(({ request }) => {
      const data = notificationData(request.content.data);
      return data && data.type === "inf.codes.notification" && match(data)
        ? [Notifications.dismissNotificationAsync(request.identifier)]
        : [];
    }),
  );
}

async function dismiss(data: NotificationData) {
  await clear((item) => sameNotice(item, data));
}

// Defined at module scope so Expo can handle a silent dismissal even when
// the WebView, relay connection and React tree do not exist.
if (remote) {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(
    task,
    async ({ data, error }) => {
      const result = Notifications.BackgroundNotificationTaskResult;
      if (error || !data || "actionIdentifier" in data) return result.NoData;
      const message = backgroundData(data.data);
      if (message?.type !== "inf.codes.dismiss") return result.NoData;
      try {
        await dismiss(message);
        return result.NewData;
      } catch {
        return result.Failed;
      }
    },
  );
  void TaskManager.isTaskRegisteredAsync(task)
    .then(async (registered) => {
      if (!registered) await Notifications.registerTaskAsync(task);
    })
    .catch(() => undefined);
}

let active: PhoneNotifications | undefined;
Notifications.setNotificationHandler({
  async handleNotification(notification) {
    const data = notificationData(notification.request.content.data);
    if (data?.type === "inf.codes.dismiss")
      void dismiss(data).catch(() => undefined);
    const show =
      !!data &&
      data.type === "inf.codes.notification" &&
      !!active &&
      (await active.accepts(data).catch(() => false));
    return {
      shouldPlaySound: show,
      shouldShowBanner: show,
      shouldShowList: show,
      shouldSetBadge: false,
    };
  },
});

export function driver(link: string): Driver {
  const namespace = digestStringAsync(CryptoDigestAlgorithm.SHA256, link);
  const key = async (nodeId: string) =>
    `inf.codes.push.${await namespace}.${nodeId}`;
  const options = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  };
  let token: Promise<string> | undefined;
  return {
    remote,
    platform: Platform.OS === "ios" ? "ios" : "android",
    randomId: () => randomUUID().replaceAll("-", ""),
    async load(nodeId) {
      const value = await SecureStore.getItemAsync(await key(nodeId), options);
      return value ? registration(JSON.parse(value)) : undefined;
    },
    async save(nodeId, value) {
      await SecureStore.setItemAsync(
        await key(nodeId),
        JSON.stringify(value ?? null),
        options,
      );
    },
    async permission(request, locale) {
      if (request && Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync(channelId, {
          name: locale === "ru" ? "Чаты" : "Chats",
          importance: Notifications.AndroidImportance.HIGH,
        });
      }
      const result = request
        ? await Notifications.requestPermissionsAsync({
            ios: { allowAlert: true, allowSound: true, allowBadge: false },
          })
        : await Notifications.getPermissionsAsync();
      if (
        result.granted ||
        result.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
      )
        return "granted";
      return result.canAskAgain ? "default" : "denied";
    },
    token(devicePushToken) {
      if (!remote) throw Error("unavailable");
      // Reuse a rotated device token to avoid triggering its listener again.
      if (!token) {
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("unavailable")), 15_000);
        });
        token = Promise.race([
          Notifications.getExpoPushTokenAsync({ projectId, devicePushToken }),
          timeout,
        ])
          .then((result) => result.data)
          .finally(() => {
            clearTimeout(timer);
            token = undefined;
          });
      }
      return token;
    },
    settings: () => Linking.openSettings(),
    async display(data, event, locale) {
      const body =
        event.kind === "custom"
          ? (event.body ?? "")
          : (locale === "ru" ? ru : en).event[event.kind];
      await Notifications.scheduleNotificationAsync({
        identifier: `${data.nodeId}-${data.id}`,
        content: {
          title: event.title ?? "inf.codes",
          body,
          sound: "default",
          data: { ...data },
        },
        trigger: Platform.OS === "android" ? { channelId } : null,
      });
    },
    prune: (nodeId, subscriptionId, ids) =>
      clear(
        (data) =>
          data.nodeId === nodeId &&
          data.subscriptionId === subscriptionId &&
          (!ids.length || (data.chatId !== null && !ids.includes(data.id))),
      ),
  };
}

export function listen(notifications: PhoneNotifications) {
  active = notifications;
  let last: string | undefined;
  const open = (response: Notifications.NotificationResponse | null) => {
    if (
      !response ||
      response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER
    )
      return;
    const data = notificationData(response.notification.request.content.data);
    if (!data || data.id === last) return;
    last = data.id;
    notifications.receive(data);
    Notifications.clearLastNotificationResponse();
  };
  const listener = Notifications.addNotificationResponseReceivedListener(open);
  open(Notifications.getLastNotificationResponse());
  const rotation = remote
    ? Notifications.addPushTokenListener((token) => notifications.renew(token))
    : undefined;
  return () => {
    if (active === notifications) active = undefined;
    listener.remove();
    rotation?.remove();
  };
}
