import { expect, mock, test } from "bun:test";
import { notificationCommand } from "./cli";

test("notification CLI preserves the owner and the chat on a manual send", async () => {
  const call = mock(async () => ({ channels: ["desktop"] }));
  const result = await notificationCommand(call, "send", undefined, {
    title: "Done",
    body: "Build complete",
    chat: "one",
    target: "office",
  });
  expect(result).toBe("Accepted by desktop");
  expect(call).toHaveBeenCalledWith(
    "push-notifications",
    "send",
    { title: "Done", body: "Build complete", chatId: "one" },
    "office",
  );
  expect(call).toHaveBeenCalledTimes(1);
});

test("notification CLI uses the same calls for chat overrides and channel tests", async () => {
  const call = mock(async () => ({ channels: [] }));
  await notificationCommand(call, "chat", "one", { level: "input-only" });
  expect(call).toHaveBeenCalledWith(
    "push-notifications",
    "chat",
    { chatId: "one", level: "input-only" },
    undefined,
  );
  await expect(notificationCommand(call, "test", "mobile", {})).rejects.toThrow(
    "No channel",
  );
  expect(call).toHaveBeenCalledWith(
    "push-notifications",
    "test",
    { channel: "mobile" },
    undefined,
  );
});

test("provisioning is local, reads stdin only and never echoes parse failures", async () => {
  const call = mock(async () => ({ id: "phone" }));
  const stdin = mock(async () => "private-value");
  await expect(
    notificationCommand(call, "add", "-", { target: "office" }, stdin),
  ).rejects.toThrow("--node");
  await expect(
    notificationCommand(call, "add", "{}", {}, stdin),
  ).rejects.toThrow("standard input");
  expect(stdin).not.toHaveBeenCalled();
  await expect(
    notificationCommand(call, "add", "-", {}, stdin),
  ).rejects.toThrow(/^Expected JSON input$/);
  expect(call).not.toHaveBeenCalled();
  const result = await notificationCommand(
    call,
    "add",
    "-",
    { json: true },
    async () =>
      JSON.stringify({ platform: "ios", label: "demo", token: "placeholder" }),
  );
  expect(result).toBe('{"id":"phone"}');
  expect(call).toHaveBeenCalledTimes(1);
});
