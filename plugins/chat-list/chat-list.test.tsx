import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Json,
  mergeState,
  PluginHost,
  Slot,
  type Snapshot,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { targets } from "../chats/model";
import { computers } from "../devices/display";
import { projects } from "../projects/model";
import { NavigationContext } from "../workbench/context";
import { changeChat, requestDeletion } from "./actions";
import { createConfirmationStore } from "./confirmation";
import {
  groupChats,
  pinned,
  projectChoices,
  projectIndex,
  projectKey,
  shortComputer,
  unassigned,
} from "./filters";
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
  expect(html).not.toContain('data-slot="select-trigger"');
  expect(html).toContain(i18n.t("filters", { ns: "chat-list" }));
  expect(html).toContain(i18n.t("allProjects", { ns: "chat-list" }));
  expect(html).toContain(i18n.t("search", { ns: "chat-list" }));
  expect(html).not.toContain('type="search"');
  expect(html).not.toContain(i18n.t("pinned", { ns: "chat-list" }));
  expect(html.match(/data-slot="context-menu-trigger"/g)).toHaveLength(3);
  expect(
    html.match(/aria-keyshortcuts="Shift\+F10 ContextMenu"/g),
  ).toHaveLength(3);
  expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(3);
  expect(html.match(/data-icon="dots-three-outline"/g)).toHaveLength(3);
  expect(html).not.toContain("dropdown-menu-trigger");
  expect(html).not.toContain("<select");
  expect(html).not.toContain('role="alertdialog"');
  expect(html).toContain(i18n.t("archiveTab", { ns: "chat-list" }));
  expect(html).not.toContain("bad type");
  expect(ctx.dispatch).not.toHaveBeenCalled();
});

test("narrow groups keep the owner ID visible for matching computer names", () => {
  const node = (name: string) => ({
    online: true,
    snapshot: { revision: 1, plugins: { devices: { computer: { name } } } },
  });
  const computer = computers({
    studio: node("Development laptop"),
    lab: node("Development laptop"),
    spare: node("Testing"),
  });
  expect(shortComputer(computer("studio"))).toBe("studio");
  expect(shortComputer(computer("lab"))).toBe("lab");
  expect(shortComputer(computer("spare"))).toBe("Testing");
  expect(computer("lab").fullName).toBe("Development laptop · lab");
});

test("one global pin group and project groups keep independent owner and worktree IDs in activity order", () => {
  const project = "root";
  const copy = "copy";
  const manual = "manual";
  const state = mergeState({
    local: "a",
    nodes: Object.fromEntries(
      ["a", "b"].map(
        (id): [string, { online: boolean; snapshot: Snapshot }] => [
          id,
          {
            online: id === "a",
            snapshot: {
              revision: 1,
              plugins: {
                projects: [
                  { id: project, name: "Atlas" },
                  { id: copy, name: "Original · Design", worktreeOf: project },
                  { id: manual, name: "Atlas" },
                  { id: "orphan", name: "Detached", worktreeOf: "removed" },
                ],
                chats: [
                  {
                    id: "archived",
                    title: "Hidden",
                    updatedAt: 90,
                    archived: true,
                    pinned: true,
                    projectId: copy,
                  },
                  {
                    id: "pin",
                    title: "Release",
                    updatedAt: 10,
                    pinned: true,
                    projectId: copy,
                  },
                  {
                    id: "original",
                    title: "Main",
                    updatedAt: 20,
                    projectId: project,
                  },
                  {
                    id: "sibling",
                    title: "UI",
                    updatedAt: 60,
                    projectId: copy,
                  },
                  {
                    id: "custom",
                    title: "Plan",
                    updatedAt: 50,
                    projectId: manual,
                  },
                  { id: "free", title: "Notes", updatedAt: 40 },
                  {
                    id: "unlisted",
                    title: "Old",
                    updatedAt: 35,
                    projectId: "removed",
                  },
                  {
                    id: "kept",
                    title: "Independent",
                    updatedAt: 30,
                    projectId: "orphan",
                  },
                ],
              },
            },
          },
        ],
      ),
    ),
  });
  const ctx = { state, dispatch: async () => null };
  const list = chats(ctx);
  const choices = projectChoices(projects(ctx), "");
  const index = projectIndex(choices);
  const key = (node: string, id: string) => JSON.stringify([node, id]);
  const options = {
    names: index.names,
    branches: new Map([[key("a", copy), "feature/logIn\natlas-ui"]]),
  };
  const rows = searchChats(list, "", "", options);
  const groups = groupChats(rows, index);
  expect(groups.map(([id]) => id)).toEqual([
    pinned,
    key("a", project),
    key("b", project),
    key("a", manual),
    key("b", manual),
    unassigned,
    key("a", "orphan"),
    key("b", "orphan"),
  ]);
  expect(groups[0][1].map((row) => row.key)).toEqual([
    key("a", "pin"),
    key("b", "pin"),
  ]);
  expect(groups[1][1].map((row) => row.item.id)).toEqual([
    "sibling",
    "original",
  ]);
  expect(groups[5][1].map((row) => row.item.id)).toEqual([
    "free",
    "free",
    "unlisted",
    "unlisted",
  ]);
  const allKeys = groups.flatMap(([, items]) => items.map((row) => row.key));
  expect(new Set(allKeys).size).toBe(rows.length);
  expect(allKeys.length).toBe(rows.length);
  expect(index.projects.get(key("a", project))?.label).not.toBe(
    index.projects.get(key("a", manual))?.label,
  );
  for (const query of ["ORIGINAL", "  feature/login ", "ATLAS-UI"]) {
    const matches = searchChats(list, query, "a", options);
    expect(matches.map((row) => row.item.id)).toEqual(["sibling", "pin"]);
    expect(groupChats(matches, index).map(([id]) => id)).toEqual([
      pinned,
      key("a", project),
    ]);
  }
  expect(searchChats(list, "login", "b", options)).toHaveLength(0);
  expect(
    searchChats(list, "Atlas", "", { ...options, project: key("b", copy) }).map(
      (row) => row.item.id,
    ),
  ).toEqual(["sibling", "pin"]);
  expect(
    searchChats(list, "", "", { ...options, project: key("a", project) }).map(
      (row) => row.item.id,
    ),
  ).toEqual(["original"]);
  const archived = searchChats(list, "atlas-ui", "", {
    ...options,
    archived: true,
  });
  expect(groupChats(archived, index)).toEqual([[pinned, [list[0]]]]);
});

function grouped() {
  const node = (
    name: string,
    online = true,
  ): { online: boolean; snapshot: Snapshot } => ({
    online,
    snapshot: {
      revision: 1,
      plugins: {
        projects: [
          { id: "p", name },
          { id: "empty", name: "Shared" },
        ],
        chats: [
          { id: "1", title: "Active", projectId: "p", updatedAt: 400 },
          {
            id: "2",
            title: "Archived",
            projectId: "p",
            updatedAt: 300,
            archived: true,
          },
          { id: "3", title: "Loose", updatedAt: 200 },
        ],
      },
    },
  });
  const state = mergeState({
    local: "laptop",
    nodes: {
      laptop: node("Research"),
      server: node("Build"),
      offline: node("Hidden", false),
    },
  });
  const dispatch = mock(
    async (_node: string, action: Action): Promise<Json> =>
      action.action === "delete" ? true : (action.payload ?? null),
  );
  const ctx = { state, dispatch };
  return { dispatch, list: chats(ctx), folders: projects(ctx) };
}

test("archived and unassigned chats filter independently of project IDs shared by devices", () => {
  const { list, folders } = grouped();
  const available = projectChoices(folders, "server");
  expect(available.map(({ item }) => item.name)).toEqual(["Build", "Shared"]);
  const project = available[0].key;
  expect(
    projectChoices(folders, "").filter(({ item }) => item.name === "Shared"),
  ).toHaveLength(3);
  const names = new Map(folders.map(({ key, item }) => [key, item.name]));
  const active = searchChats(list, "", "", { project });
  expect(active).toHaveLength(1);
  expect(active[0]).toMatchObject({
    nodeId: "server",
    item: { title: "Active" },
  });
  expect(projectKey(active[0])).toBe(project);
  expect(searchChats(list, "build", "", { names })).toEqual(active);
  expect(searchChats(list, "", "laptop", { project })).toHaveLength(0);
  expect(searchChats(list, "", "", { project: available[1].key })).toHaveLength(
    0,
  );
  expect(searchChats(list, "", "", { project: unassigned })).toHaveLength(3);
  expect(searchChats(list, "", "", { archived: true })).toHaveLength(3);
  expect(searchChats(list, "", "", { archived: true, project })).toMatchObject([
    { nodeId: "server", item: { title: "Archived" } },
  ]);
  expect(searchChats(list, "archived")).toHaveLength(0);
  names.delete(project);
  expect(
    searchChats(list, "Active", "", { project: unassigned, names }),
  ).toEqual(active);
  expect(
    searchChats(list, "", "", { archived: true, project: unassigned, names }),
  ).toMatchObject([{ nodeId: "server", item: { title: "Archived" } }]);
});

test("pinning uses the row owner, requires an exact receipt and never toggles on replay", async () => {
  const { dispatch, list } = grouped();
  const [row] = searchChats(list, "Active", "server");
  const [offline] = searchChats(list, "Active", "offline");
  expect(await changeChat(row, "pin")).toBeUndefined();
  expect(await changeChat(row, "unpin")).toBeUndefined();
  expect(await changeChat(offline, "pin")).toBe("unavailable");
  expect(dispatch.mock.calls).toEqual(
    [true, false].map((pinned) => [
      "server",
      { plugin: "chats", action: "pin", payload: { id: "1", pinned } },
    ]),
  );
  dispatch.mockResolvedValueOnce({ id: "other", pinned: true });
  dispatch.mockResolvedValueOnce({ id: "1" });
  expect(await changeChat(row, "pin")).toBe("uncertain");
  expect(await changeChat(row, "unpin")).toBe("uncertain");
});

test("archive, restore and permanent deletion target the row owner and never dispatch offline", async () => {
  const { list, dispatch } = grouped();
  const [active] = searchChats(list, "Active", "server");
  const [archived] = searchChats(list, "", "server", { archived: true });
  const [offline] = searchChats(list, "", "offline");
  expect(await changeChat(active, "archive")).toBeUndefined();
  expect(await changeChat(archived, "restore")).toBeUndefined();
  expect(await changeChat(archived, "delete")).toBeUndefined();
  expect(await changeChat(offline, "delete")).toBe("unavailable");
  expect(await changeChat(offline, "archive")).toBe("unavailable");
  expect(dispatch.mock.calls).toEqual([
    [
      "server",
      {
        plugin: "chats",
        action: "archive",
        payload: { id: "1", archived: true },
      },
    ],
    [
      "server",
      {
        plugin: "chats",
        action: "archive",
        payload: { id: "2", archived: false },
      },
    ],
    ["server", { plugin: "chats", action: "delete", payload: { id: "2" } }],
  ]);
});

test("bad receipts, rejected actions and ambiguous delivery are never retried", async () => {
  const { list, dispatch } = grouped();
  const [row] = searchChats(list, "Active", "laptop");
  dispatch.mockResolvedValueOnce({ id: "other", archived: true });
  dispatch.mockResolvedValueOnce({ id: row.item.id, archived: false });
  dispatch.mockResolvedValueOnce(null);
  dispatch.mockRejectedValueOnce("outcome_unknown");
  dispatch.mockRejectedValueOnce("busy");
  dispatch.mockRejectedValueOnce("forbidden");
  dispatch.mockRejectedValueOnce(Error("private"));
  expect(await changeChat(row, "archive")).toBe("uncertain");
  expect(await changeChat(row, "archive")).toBe("uncertain");
  expect(await changeChat(row, "delete")).toBe("uncertain");
  expect(await changeChat(row, "delete")).toBe("uncertain");
  expect(await changeChat(row, "archive")).toBe("busy");
  expect(await changeChat(row, "delete")).toBe("denied");
  expect(await changeChat(row, "delete")).toBe("failed");
  expect(dispatch).toHaveBeenCalledTimes(7);
});

test("translations for the sidebar have matching keys and interpolation names", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
  for (const key of Object.keys(ru) as (keyof typeof ru)[]) {
    expect(en[key].match(/{{\w+}}/g)).toEqual(ru[key].match(/{{\w+}}/g));
  }
});

test("the first delete always asks and skip is saved only for a confirmed, successful deletion", async () => {
  const { list, dispatch } = grouped();
  const [row] = searchChats(list, "Active", "server");
  const storage = new Map<string, string>();
  const browser = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
  };
  const store = createConfirmationStore(browser);
  const notify = mock(() => {});
  const stop = store.subscribe(notify);
  expect(await requestDeletion(row, undefined, store)).toBe("confirm");
  expect(await requestDeletion(row, undefined, store)).toBe("confirm");
  expect(dispatch).not.toHaveBeenCalled();
  expect(storage.size).toBe(0);
  dispatch.mockRejectedValueOnce("busy");
  dispatch.mockResolvedValueOnce(null);
  expect(await requestDeletion(row, { skip: true }, store)).toBe("busy");
  expect(await requestDeletion(row, { skip: true }, store)).toBe("uncertain");
  expect(storage.size).toBe(0);
  expect(await requestDeletion(row, { skip: false }, store)).toBeUndefined();
  expect(store.get()).toBe(true);
  expect(notify).not.toHaveBeenCalled();
  expect(await requestDeletion(row, { skip: true }, store)).toBeUndefined();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(createConfirmationStore(browser).get()).toBe(false);
  expect(await requestDeletion(row, undefined, store)).toBeUndefined();
  store.set(true);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(await requestDeletion(row, undefined, store)).toBe("confirm");
  expect(createConfirmationStore(browser).get()).toBe(true);
  expect(dispatch).toHaveBeenCalledTimes(5);
  stop();
});

test("invalid or denied local storage never disables confirmation by default", () => {
  for (const saved of ["", "no", "FALSE", "0", null]) {
    const store = createConfirmationStore({
      localStorage: { getItem: () => saved, setItem() {} },
    });
    expect(store.get()).toBe(true);
  }
  const blocked = {
    get localStorage(): Storage {
      throw Error("not available");
    },
  };
  const store = createConfirmationStore(blocked);
  expect(store.get()).toBe(true);
  store.set(false);
  expect(store.get()).toBe(false);
  expect(createConfirmationStore(blocked).get()).toBe(true);
});
