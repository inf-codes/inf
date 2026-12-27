import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Json,
  mergeState,
  PluginHost,
  Slot,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { targets } from "../chats/model";
import { NavigationContext } from "../workbench/context";
import chatList, { chats, searchChats } from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

registerTranslations(chatList.id, { en, ru });

function context() {
  const snapshot = (revision: number, rows: Json) => ({
    revision,
    plugins: { chats: rows },
  });
  const state = mergeState({
    local: "workstation",
    nodes: {
      laptop: {
        online: true,
        snapshot: snapshot(1, [
          { id: "1", title: "Заметки", updatedAt: 300, messageCount: 2 },
          { id: "x", title: "invalid date", updatedAt: -1 },
          { id: "y", title: "bad type", updatedAt: "yesterday" },
          null,
        ]),
      },
      workstation: {
        online: true,
        snapshot: snapshot(74, [{ id: "1", title: "<plan>", updatedAt: 200 }]),
      },
      server: {
        online: false,
        snapshot: snapshot(98, [{ id: "1", title: "Offline", updatedAt: 100 }]),
      },
      unknown: { online: true, snapshot: null },
      malformed: { online: true, snapshot: snapshot(1, null) },
    },
  });
  const dispatch = mock(async (_target: string, _action: Action) => null);
  return { state, dispatch };
}

test("source-aware ordering, search and chat actions survive equal local IDs and unrelated revisions", async () => {
  const ctx = context();
  const list = chats(ctx);
  expect(list.map(({ nodeId }) => nodeId)).toEqual([
    "laptop",
    "workstation",
    "server",
  ]);
  expect(new Set(list.map(({ key }) => key)).size).toBe(3);
  expect(searchChats(list, "  зАмеТКИ  ")).toEqual([list[0]]);
  expect(searchChats(list, "SERVER")).toEqual([list[2]]);
  expect(searchChats(list, "missing")).toEqual([]);
  expect(searchChats(list, "", "server")).toEqual([list[2]]);
  expect(searchChats(list, "Заметки", "server")).toEqual([]);
  expect(targets(ctx)).toEqual(["workstation", "laptop"]);
  expect(list[1].item.messageCount).toBe(0);
  expect(list[2].online).toBe(false);
  await list[0].call("send", { id: list[0].item.id, text: "hello" });
  expect(ctx.dispatch).toHaveBeenLastCalledWith("laptop", {
    plugin: "chats",
    action: "send",
    payload: { id: "1", text: "hello" },
  });
});

test("a sidebar renders escaped titles and offline state and selects the right owner without fetching private messages", () => {
  const ctx = context();
  const navigation = {
    selected: { nodeId: "workstation", id: "1" },
    select() {},
    openSidebar() {},
  };
  const host = {
    id: "workbench",
    Component: () => <Slot name="primarySidebar" />,
  };
  const html = renderToStaticMarkup(
    <NavigationContext value={navigation}>
      <PluginHost plugins={[host, chatList]} {...ctx} />
    </NavigationContext>,
  );
  expect(chatList.optional).toBe(true);
  expect(html).toContain("&lt;plan&gt;");
  expect(html).toContain(i18n.t("offline", { ns: "chat-list" }));
  expect(html.match(/aria-current="true"/g)).toHaveLength(1);
  expect(html).not.toContain("bad type");
  expect(ctx.dispatch).not.toHaveBeenCalled();
});

test("translations for the sidebar have matching keys and interpolation names", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
  for (const key of Object.keys(ru) as (keyof typeof ru)[]) {
    expect(en[key].match(/{{\w+}}/g)).toEqual(ru[key].match(/{{\w+}}/g));
  }
});
