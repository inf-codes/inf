import { expect, mock, test } from "bun:test";
import { registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Json,
  mergeState,
  settingsPages,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerContext } from "../chats/model";
import plugin, { Projects } from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  changeProject,
  createProject,
  projects,
  readFolders,
  readProject,
} from "./model";

registerTranslations(plugin.id, { en, ru });

const node = (name: string) => ({
  online: true,
  snapshot: {
    revision: 1,
    plugins: {
      projects: [{ id: "p", name, path: "/private/not-in-snapshot" }],
    },
  },
});
const state = mergeState({
  local: "mac",
  nodes: { mac: node("Local"), server: node("Remote <project>") },
});
function dispatchMock() {
  return mock(
    async (_target: string, _action: Action): Promise<Json> => ({
      id: "new",
      name: "New",
      path: "/private/path",
    }),
  );
}

test("composer resolves a project on its own host and requests no paths while closed", () => {
  const dispatch = dispatchMock();
  const onProject = mock(() => {});
  const render = (id?: string) =>
    renderToStaticMarkup(
      <ComposerContext
        value={{
          nodeId: "server",
          id,
          projectId: "p",
          online: true,
          locked: false,
          onProject,
          insert: () => {},
          voiceBusy: () => {},
          bind: () => () => {},
        }}
      >
        <Projects state={state} dispatch={dispatch} />
      </ComposerContext>,
    );
  expect(plugin.slot).toBe("chat-composer.project");
  const rows = projects({ state, dispatch });
  expect(rows).toHaveLength(2);
  expect(rows[0].item).toEqual({ id: "p", name: "Local" });
  expect(rows[0].key).not.toBe(rows[1].key);
  const draft = render();
  expect(draft).toContain("Remote &lt;project&gt;");
  expect(draft).not.toContain("Local");
  expect(draft).not.toContain("/private/");
  expect(draft).toContain('aria-haspopup="menu"');
  const existing = render("chat-1");
  expect(existing).toContain("Remote &lt;project&gt;");
  expect(existing).not.toContain('aria-haspopup="menu"');
  expect(dispatch).not.toHaveBeenCalled();
  expect(onProject).not.toHaveBeenCalled();
});

test("projects owns a standalone localized settings page, independent of the composer", () => {
  const [page] = settingsPages([plugin]);
  expect(page.key).toBe("projects/folders");
  expect(page.title).toEqual({ ru: "Проекты", en: "Projects" });
  const dispatch = dispatchMock();
  const render = (view: typeof state) =>
    renderToStaticMarkup(
      <page.Component id="projects" state={view} dispatch={dispatch} />,
    );
  const markup = render(state);
  expect(markup).toContain("mac");
  expect(markup).toContain(en.add);
  expect(markup).not.toContain("/private/");
  expect(render(mergeState({ local: null, nodes: {} }))).toContain(
    en.noMachine,
  );
  const offline = render(
    mergeState({
      local: null,
      nodes: { server: { ...node("Remote"), online: false } },
    }),
  );
  expect(offline).toContain("server is offline.");
  expect(offline).toContain("disabled");
  expect(dispatch).not.toHaveBeenCalled();
});

test("paths are private list entries and never become public project fields", () => {
  const a = { id: "a", name: "Shared", path: "/project/one" };
  const b = { id: "b", name: "Shared", path: "C:\\work\\two" };
  expect(readFolders([a, b])).toEqual([a, b]);
  expect(readProject(a)).toEqual({ id: "a", name: "Shared" });
  expect(readProject({ id: "a", name: " " })).toBeUndefined();
  expect(readFolders([a, { ...b, id: "a" }])).toBeUndefined();
  expect(readFolders([{ ...a, path: "relative" }])).toBeUndefined();
  expect(readFolders([null])).toBeUndefined();
  expect(readFolders({ id: "error" })).toBeUndefined();
  expect(readFolders([])).toEqual([]);
});

test("create validates absolute paths, byte limits and optional names without sending a chat", async () => {
  const dispatch = dispatchMock();
  for (const path of [
    "",
    "relative/path",
    "~/project",
    "C:folder",
    "/folder\nnext",
    `/${"я".repeat(2048)}`,
  ]) {
    expect(await createProject(dispatch, "server", path, "Name")).toEqual({
      error: "invalidPath",
    });
  }
  for (const name of [
    "bad/path",
    "other\\folder",
    "new\nline",
    "x".repeat(121),
  ]) {
    expect(await createProject(dispatch, "server", "/repo", name)).toEqual({
      error: "invalidName",
    });
  }
  expect(dispatch).not.toHaveBeenCalled();
  expect(
    await createProject(dispatch, "server", "/repo with spaces", " "),
  ).toEqual({ project: { id: "new", name: "New" } });
  expect(dispatch).toHaveBeenLastCalledWith("server", {
    plugin: "projects",
    action: "create",
    payload: { path: "/repo with spaces" },
  });
  const path = "C:\\projects\\service";
  await createProject(dispatch, "mac", path, "  Service  ");
  expect(dispatch).toHaveBeenLastCalledWith("mac", {
    plugin: "projects",
    action: "create",
    payload: { path, name: "Service" },
  });
  expect(dispatch).toHaveBeenCalledTimes(2);
});

test("invalid or ambiguous receipts never trigger a second create", async () => {
  const dispatch = dispatchMock();
  dispatch.mockRejectedValueOnce("outcome_unknown");
  dispatch.mockResolvedValueOnce(null);
  dispatch.mockRejectedValueOnce("invalid_payload");
  dispatch.mockRejectedValueOnce("forbidden");
  dispatch.mockRejectedValueOnce(Error("private failure"));
  for (const error of [
    "unknown",
    "unknown",
    "invalidFolder",
    "denied",
    "failed",
  ] as const)
    expect(await createProject(dispatch, "server", "/repo", "")).toEqual({
      error,
    });
  expect(dispatch).toHaveBeenCalledTimes(5);
});

test("project mutations validate names, isolate node-local IDs and check receipts", async () => {
  const dispatch = dispatchMock();
  const rename = (name: string) =>
    changeProject(dispatch, "server", "p", { action: "rename", name });
  const remove = () =>
    changeProject(dispatch, "mac", "p", { action: "delete" });
  for (const name of [
    "",
    "  ",
    "bad/name",
    "bad\\name",
    "a\nb",
    "я".repeat(121),
  ])
    expect(await rename(name)).toBe("invalidName");
  expect(dispatch).not.toHaveBeenCalled();
  const name = "🌱".repeat(120);
  dispatch.mockResolvedValueOnce({ id: "p", name });
  dispatch.mockResolvedValueOnce(true);
  expect(await rename(`  ${name}  `)).toBeUndefined();
  expect(await remove()).toBeUndefined();
  expect(dispatch.mock.calls).toEqual([
    [
      "server",
      { plugin: "projects", action: "rename", payload: { id: "p", name } },
    ],
    ["mac", { plugin: "projects", action: "delete", payload: { id: "p" } }],
  ]);
  dispatch.mockResolvedValueOnce({ id: "other", name });
  dispatch.mockResolvedValueOnce({ id: "p", name: "unrelated" });
  dispatch.mockResolvedValueOnce({ deleted: true });
  dispatch.mockRejectedValueOnce("outcome_unknown");
  dispatch.mockRejectedValueOnce("unavailable");
  dispatch.mockRejectedValueOnce("forbidden");
  expect(await rename(name)).toBe("unknown");
  expect(await rename(name)).toBe("unknown");
  expect(await remove()).toBe("unknown");
  expect(await remove()).toBe("unknown");
  expect(await rename(name)).toBe("changed");
  expect(await remove()).toBe("denied");
  expect(dispatch).toHaveBeenCalledTimes(8);
});

test("project translations have matching keys and interpolation names", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
  for (const key of Object.keys(ru) as (keyof typeof ru)[])
    expect(en[key].match(/{{\w+}}/g)).toEqual(ru[key].match(/{{\w+}}/g));
});
