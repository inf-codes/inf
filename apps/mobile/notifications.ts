import Constants from "expo-constants";
import * as Expo from "expo-notifications";
import * as Tasks from "expo-task-manager";
import { Platform } from "react-native";

const extra = Constants.expoConfig?.extra;
const projectId = extra?.eas?.projectId;
const remote =
  typeof projectId === "string" &&
  projectId.length > 0 &&
  (Platform.OS === "ios" || extra?.androidNotifications === true);
const task = "inf.codes.notification.dismiss";
type Data = Record<string, unknown>;

function target(input: unknown) {
  if (!input || typeof input !== "object") return;
  const { nodeId, chatId, id, kind } = input as Data;
  if (
    typeof nodeId !== "string" ||
    !/^[\w.-]{1,128}$/.test(nodeId) ||
    typeof chatId !== "string" ||
    !/^[\w.-]{0,128}$/.test(chatId) ||
    typeof id !== "string" ||
    !/^[a-f0-9]{32}$/.test(id) ||
    typeof kind !== "string" ||
    !["input", "error", "finished", "test", "update", "dismiss"].includes(kind)
  )
    return;
  return { nodeId, chatId, id, kind };
}

async function dismiss({ nodeId, chatId, id }: Data) {
  const active = await Expo.getPresentedNotificationsAsync();
  await Promise.all(
    active.map(async ({ request }) => {
      const row = target(request.content.data);
      if (
        row &&
        row.nodeId === nodeId &&
        row.chatId === chatId &&
        (id === undefined || row.id === id)
      )
        await Expo.dismissNotificationAsync(request.identifier);
    }),
  );
}

if (remote) {
  Tasks.defineTask<Expo.NotificationTaskPayload>(
    task,
    async ({ data, error }) => {
      const result = Expo.BackgroundNotificationTaskResult;
      if (error || !data || "actionIdentifier" in data) return result.NoData;
      try {
        const payload = data.data;
        const row = target(
          typeof payload.dataString === "string"
            ? JSON.parse(payload.dataString)
            : payload,
        );
        if (row?.kind !== "dismiss") return result.NoData;
        await dismiss(row);
        return result.NewData;
      } catch {
        return result.Failed;
      }
    },
  );
  void Tasks.isTaskRegisteredAsync(task)
    .then((registered) =>
      registered ? undefined : Expo.registerTaskAsync(task),
    )
    .catch(() => undefined);
}

Expo.setNotificationHandler({
  async handleNotification({ request }) {
    const row = target(request.content.data);
    if (row?.kind === "dismiss") void dismiss(row).catch(() => undefined);
    const show = !!row && row.kind !== "dismiss";
    return {
      shouldShowBanner: show,
      shouldShowList: show,
      shouldPlaySound: show,
      shouldSetBadge: false,
    };
  },
});

let token: Promise<string> | undefined;
export async function notifications(method: string, params: Data) {
  switch (method) {
    case "notifications.take": {
      const response = Expo.getLastNotificationResponse();
      if (!response) return null;
      Expo.clearLastNotificationResponse();
      const row = target(response.notification.request.content.data);
      if (!row || row.kind === "dismiss") return null;
      return { id: row.id, nodeId: row.nodeId, chatId: row.chatId };
    }
    case "notifications.dismiss":
      await dismiss(params);
      return null;
    case "notifications.status":
    case "notifications.request": {
      if (!remote) return { permission: "unavailable" };
      if (Platform.OS === "android" && method === "notifications.request")
        await Expo.setNotificationChannelAsync("chats", {
          name: "Chats",
          importance: Expo.AndroidImportance.HIGH,
        });
      const status =
        method === "notifications.request"
          ? await Expo.requestPermissionsAsync()
          : await Expo.getPermissionsAsync();
      if (!status.granted) {
        token = undefined;
        return { permission: status.canAskAgain ? "default" : "denied" };
      }
      token ??= Expo.getExpoPushTokenAsync({ projectId })
        .then((result) => result.data)
        .catch(() => {
          token = undefined;
          throw Error("Could not register this phone for notifications");
        });
      return { permission: "granted", token: await token };
    }
    default:
      throw Error("Unsupported notification request");
  }
}

if (remote)
  Expo.addPushTokenListener(() => {
    token = undefined;
  });
