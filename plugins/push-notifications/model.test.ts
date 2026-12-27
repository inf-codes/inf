import { expect, test } from "bun:test";
import { canOpen, Inbox, type Notice, notices, settings } from "./model";
import { listenMobile, openNotification } from "./open";

const event: Notice = {
  id: "a".repeat(32),
  chatId: "chat",
  channels: ["desktop"],
  kind: "finished",
};

test("a reconnect is silent and a newly routed channel displays only once", () => {
  const box = new Inbox();
  const waiting = { ...event, id: "b".repeat(32), channels: [] };
  const blank = { show: [], read: [], close: [] };
  expect(box.update([event, waiting], "desktop", null)).toEqual(blank);
  const sent = { ...event, id: waiting.id };
  expect(box.update([event, sent], "desktop", null).show).toEqual([sent]);
  expect(box.current(sent.id)).toBe(true);
  expect(box.update([event, sent], "desktop", null)).toEqual(blank);
  expect(box.update([event, sent], "desktop", "chat")).toEqual({
    show: [],
    close: [event.id, sent.id],
    read: [event.id, sent.id],
  });
  expect(box.current(sent.id)).toBe(false);
  expect(box.update([event, sent], "desktop", "chat")).toEqual(blank);
  expect(box.update([], "desktop", null).close).toEqual([event.id, sent.id]);
});

test("reading a pending notification supersedes delayed delivery only on its owner", () => {
  const a = new Inbox();
  const b = new Inbox();
  const pending = { ...event, channels: [] };
  expect(a.update([pending], "desktop", "chat").read).toEqual([event.id]);
  expect(b.update([pending], "desktop", null).read).toEqual([]);
  expect(a.update([event], "desktop", null).show).toEqual([]);
  expect(b.update([event], "desktop", null).show).toEqual([event]);
  expect(b.update([], "desktop", null).close).toEqual([event.id]);
  expect(b.current(event.id)).toBe(false);
});

test("malformed rows and free text on automatic notices never reach banners", () => {
  expect(
    notices({
      events: [
        null,
        { ...event, channels: ["unknown"] },
        { ...event, kind: "custom" },
        { ...event, kind: "unknown" },
        { ...event, id: "bad" },
        { ...event, title: "hidden", body: "hidden" },
      ],
    }),
  ).toEqual([event]);
  expect(settings({ settings: { desktopEnabled: true } })).toBeNull();
  expect(canOpen([{ id: "chat", archived: true }], "chat")).toBe(false);
});

test("cold-start taps retain only the last node and chat, once", () => {
  const received: unknown[] = [];
  openNotification({ nodeId: "old", chatId: "chat" });
  openNotification({ nodeId: "new", chatId: "chat" });
  const stop = listenMobile((value) => received.push(value));
  stop();
  listenMobile((value) => received.push(value))();
  expect(received).toEqual([{ nodeId: "new", chatId: "chat" }]);
});
