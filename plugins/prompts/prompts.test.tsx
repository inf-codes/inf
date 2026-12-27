import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  ComposerActions,
  type Json,
  mergeState,
  type NetworkView,
  PluginHost,
  Slot,
} from "@inf.codes/plugin-sdk";
import { TooltipProvider } from "@inf.codes/ui/components/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { Browser } from "./browser";
import { Editor } from "./editor";
import library from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  archive,
  destinations,
  edit,
  failure,
  inspect,
  prompts,
  save,
  search,
} from "./model";

registerTranslations("prompts", { en, ru });
const t = (key: keyof typeof ru) => i18n.t(key, { ns: "prompts" });

const prompt = {
  id: "same-id",
  title: "Ревью",
  text: "<check> Проверить текст",
  archived: false,
  version: 3,
};

function node(rows?: Json[], online = true) {
  const plugins: Record<string, Json> = {
    plugins: {
      prompts: {
        manifest: {
          id: "prompts",
          title: "Prompts",
          api: 1,
          version: "1",
          slot: "activityBar",
          methods: ["create", "update", "list", "archive"],
          calls: [],
        },
        status: "enabled",
        required: true,
        digest: null,
        revision: 0,
        writer: "",
      },
    },
  };
  if (rows) plugins.prompts = rows;
  return { online, snapshot: { revision: 1, plugins } };
}

function context(
  nodes: NetworkView["nodes"] = {
    laptop: node([{ ...prompt, title: "Offline" }], false),
    server: node([
      prompt,
      { ...prompt, id: "old", archived: true, title: "Archived" },
    ]),
    mac: node(),
  },
) {
  return {
    state: mergeState({ local: "mac", nodes }),
    dispatch: mock(async (_target: string, _action: Action) => null),
  };
}

test("the library merges sources, rejects malformed records and excludes archived prompts from insertion", () => {
  const ctx = context();
  const list = prompts(ctx);
  expect(destinations(ctx.state)).toEqual(["mac", "server"]);
  expect(list).toHaveLength(3);
  expect(list[0].key).not.toBe(list[1].key);
  expect(search(list, "  ТЕКСТ  ревью ")).toEqual([list[1]]);
  expect(search(list, "laptop")).toEqual([list[0]]);
  expect(search(list, "Archived")).toBeEmpty();
  expect(search(list, "", true)).toEqual([list[2]]);
  expect(
    prompts(
      context({
        mac: node([
          { ...prompt, version: 0 },
          { ...prompt, archived: 0 },
          null,
        ]),
      }),
    ),
  ).toBeEmpty();

  const html = renderToStaticMarkup(<Browser rows={list} choose={() => {}} />);
  expect(html).toContain("&lt;check&gt;");
  expect(html).toContain(t("offline"));
  expect(html).not.toContain("Archived");
  expect(ctx.dispatch).not.toHaveBeenCalled();
});

test("create works on a computer with no prompts snapshot and respects Rust character limits", async () => {
  const ctx = context();
  const draft = {
    nodeId: "mac",
    title: "  Проверка ",
    text: "🧩".repeat(4096),
  };
  await save(ctx, draft);
  expect(ctx.dispatch).toHaveBeenLastCalledWith("mac", {
    plugin: "prompts",
    action: "create",
    payload: { title: "Проверка", text: draft.text },
  });
  for (const change of [
    { title: " " },
    { text: "  " },
    { title: "x".repeat(121) },
    { text: `${draft.text}x` },
  ]) {
    expect(() => save(ctx, { ...draft, ...change })).toThrow("invalid_payload");
  }
  expect(ctx.dispatch).toHaveBeenCalledTimes(1);
});

test("editing, archiving and restoring use the original computer and version", async () => {
  const ctx = context();
  const [offline, active, archived] = prompts(ctx);
  await save(ctx, { ...edit(active), text: "  new\n" });
  expect(ctx.dispatch).toHaveBeenLastCalledWith("server", {
    plugin: "prompts",
    action: "update",
    payload: {
      id: prompt.id,
      version: 3,
      title: prompt.title,
      text: "  new\n",
    },
  });
  for (const row of [active, archived]) {
    await archive(row);
    expect(ctx.dispatch).toHaveBeenLastCalledWith("server", {
      plugin: "prompts",
      action: "archive",
      payload: { id: row.item.id, version: 3, archived: !row.item.archived },
    });
  }
  expect(() => archive(offline)).toThrow("offline");
  expect(ctx.dispatch).toHaveBeenCalledTimes(3);
});

test("conflicting and disconnected edits keep the local text and never fall back to another computer", () => {
  const [, row] = prompts(context());
  const draft = { ...edit(row), text: "my draft" };
  const connected = context({
    mac: node(),
    server: node([{ ...prompt, version: 4, text: "updated remotely" }]),
  });
  const disconnected = context({ mac: node(), server: node([prompt], false) });
  expect(() => save(connected, draft)).toThrow("busy");
  expect(() => save(disconnected, draft)).toThrow("offline");
  const render = (ctx: ReturnType<typeof context>) =>
    renderToStaticMarkup(
      <Editor
        draft={draft}
        rows={prompts(ctx)}
        targets={destinations(ctx.state)}
        error={null}
        pending={false}
        change={() => {}}
        onSave={() => {}}
      />,
    );
  const conflict = render(connected);
  expect(conflict).toContain("my draft");
  expect(conflict).toContain("updated remotely");
  expect(conflict).toContain(t("asCopy"));
  expect(conflict).not.toContain('type="submit"');
  const offline = render(disconnected);
  expect(offline).toContain("my draft");
  expect(offline).toContain(t("offlineError"));
  expect(offline).toMatch(
    /<button(?=[^>]*type="submit")(?=[^>]* disabled="")[^>]*>/,
  );
  expect(
    inspect(draft, prompts(connected), destinations(connected.state)).conflict,
  ).toBe(true);
  expect(connected.dispatch).not.toHaveBeenCalled();
  expect(disconnected.dispatch).not.toHaveBeenCalled();
  expect(failure("busy")).toBe("conflict");
  expect(failure("outcome_unknown")).toBe("unknown");
});

test("the mandatory plugin exposes a library on the rail and a picker only inside a composer", () => {
  const ctx = context();
  const insert = mock(() => {});
  function shell(composer: boolean) {
    return renderToStaticMarkup(
      <PluginHost
        {...ctx}
        plugins={[
          library,
          {
            id: "workbench",
            Component: () => (
              <TooltipProvider>
                <Slot name="activityBar" />
                {composer ? (
                  <ComposerActions onInsert={insert} />
                ) : (
                  <Slot name="composer-actions" />
                )}
              </TooltipProvider>
            ),
          },
        ]}
      />,
    );
  }
  expect(shell(false)).toContain(t("title"));
  expect(shell(false)).not.toContain(t("insert"));
  expect(shell(true)).toContain(t("insert"));
  expect(shell(true)).not.toContain(prompt.title);
  expect(ctx.dispatch).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
});

test("both translations cover the same labels and placeholders", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
  for (const key of Object.keys(ru) as (keyof typeof ru)[]) {
    expect(en[key].match(/{{\w+}}/g)).toEqual(ru[key].match(/{{\w+}}/g));
  }
});
