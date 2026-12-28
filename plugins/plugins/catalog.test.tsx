import { expect, mock, test } from "bun:test";
import {
  getLanguagePreference,
  registerTranslations,
  setLanguage,
} from "@inf.codes/i18n";
import {
  type Installation,
  mergeState,
  PluginHost,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { official } from "../index";
import { changePlugin, type Operation, search, sections } from "./catalog";
import plugin, { Results } from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

registerTranslations("plugins", { en, ru });

const item: Installation = {
  manifest: {
    id: "counter",
    api: 1,
    title: "Счётчик",
    version: "1.0",
    calls: ["chats.list"],
    methods: [],
    slot: "root",
  },
  listing: {
    marketplace: "inf.codes",
    source: "builtin:counter",
    description: "Показывает число чатов.",
    category: "Общение",
    tags: ["количество"],
    locales: {
      en: {
        title: "Chat count",
        description: "Shows your conversation count.",
        category: "Communication",
        tags: ["stats"],
      },
    },
  },
  sources: ["mac", "laptop"],
  status: "available",
  digest: null,
  required: false,
  writer: "mac",
  revision: 1,
};

test("the store can be opened from its persistent activity button", () => {
  const state = mergeState({ local: "mac", nodes: {} });
  expect(
    renderToStaticMarkup(
      <PluginHost
        plugins={[{ ...plugin, slot: "root" }]}
        state={state}
        dispatch={async () => null}
      />,
    ),
  ).toMatch(/<button[^>]+aria-label="(Plugins|Плагины)"/);
});

test("discovery searches both locales, id, description, marketplace, category and tags", () => {
  const [hit] = search(
    [item],
    "en-US",
    " СЧЕТЧИК  COUNTER   число inf.codes communication stats ",
    false,
  );
  expect(hit.title).toBe("Chat count");
  expect(search([item], "ru", "conversation количество", false)[0].title).toBe(
    "Счётчик",
  );
  expect(search([item], "en", "conversation missing", false)).toEqual([]);
  expect(
    search([{ ...item, listing: undefined }], "en", "counter", false)[0].title,
  ).toBe("Счётчик");
});

test("installed includes disabled and required plugins but not available ones", () => {
  const entries = [
    { ...item, required: true, status: "enabled" },
    item,
    { ...item, status: "disabled" },
  ] satisfies Installation[];
  const result = search(entries, "en", "", true);
  expect(result.map(({ entry }) => entry.status)).toEqual([
    "disabled",
    "enabled",
  ]);
});

test("LaTeX is available after upgrade and respects a later group choice", () => {
  const entry = mergeState({ local: "mac", nodes: {} }, official).catalog.get(
    "latex",
  );
  if (!entry) throw new Error("Missing LaTeX plugin");
  expect(entry).toMatchObject({
    manifest: {
      title: "LaTeX",
      methods: [],
      calls: [],
      slot: "chat-renderer.text",
    },
    required: false,
    status: "enabled",
    digest: null,
  });
  for (const [locale, query] of [
    ["ru", "формулы"],
    ["en", "equations"],
  ]) {
    expect(search([entry], locale, query, true)[0]?.title).toBe("LaTeX");
  }
  const { id, title, version, slot } = entry.manifest;
  function node(revision: number, status: string) {
    const latex = {
      manifest: { id, title, version, slot, api: 1, methods: [], calls: [] },
      writer: "mac",
      required: false,
      digest: null,
      status,
      revision,
    };
    return {
      online: true,
      snapshot: { revision, plugins: { plugins: { latex } } },
    };
  }
  const current = (nodes: Record<string, ReturnType<typeof node>>) =>
    mergeState({ local: "mac", nodes }, official).catalog.get("latex")?.status;
  expect(current({ mac: node(0, "disabled") })).toBe("enabled");
  const mac = node(1, "disabled");
  expect(current({ mac, laptop: node(0, "enabled") })).toBe("disabled");
  expect(current({ mac, laptop: node(2, "enabled") })).toBe("enabled");
});

test("category and sort use localized names across sections and include disabled installations", () => {
  const entries = [
    { ...item, status: "disabled" },
    ...official,
  ] satisfies Installation[];
  const titles = (sort: "ascending" | "descending" | "status") =>
    search(entries, "en", "", true, { category: "Communication", sort }).map(
      ({ title }) => title,
    );
  expect(titles("ascending")).toEqual(["Chat count", "Chat sidebar"]);
  expect(titles("descending")).toEqual(["Chat sidebar", "Chat count"]);
  expect(titles("status")).toEqual(["Chat sidebar", "Chat count"]);
  expect(
    search(entries, "ru", "stats", true, { category: "Общение" }),
  ).toMatchObject([{ title: "Счётчик" }]);
  expect(
    search(entries, "ru", "stats", false, { category: "Система" }),
  ).toEqual([]);
});

test("catalog sections never duplicate entries or promote a third-party listing by its name", () => {
  const groups = sections(search([item, ...official], "ru", "", false));
  expect(groups.extensions.map(({ entry }) => entry)).toEqual([item]);
  const ids = [
    ...groups.tools,
    ...groups.components,
    ...groups.development,
  ].map(({ entry }) => entry.manifest.id);
  expect(ids.sort()).toEqual(
    official.map(({ manifest }) => manifest.id).sort(),
  );
  expect(
    groups.tools.slice(0, 2).map(({ entry }) => entry.manifest.id),
  ).toEqual(["automations", "chat-list"]);
  expect(
    groups.development.map(({ entry }) => entry.manifest.id).sort(),
  ).toEqual(["slot-catalog", "slot-overlay"]);
});

test("all built-ins have a localized guide, usage steps and interface labels where applicable", () => {
  for (const locale of [ru, en]) {
    for (const { manifest } of official) {
      const guide = locale.guides[manifest.id as keyof typeof locale.guides];
      expect(guide.overview.trim()).toBeTruthy();
      expect(guide.features.length).toBeGreaterThan(0);
      expect(guide.steps.length).toBeGreaterThan(0);
      if (manifest.slot)
        expect(Object.hasOwn(locale.slots, manifest.id)).toBe(true);
    }
  }
});

test("translated cards don't expose system controls or actionable offline buttons", async () => {
  const previous = getLanguagePreference();
  const render = (entry: Installation) =>
    renderToStaticMarkup(
      <Results
        entries={[entry]}
        query=""
        clear={() => {}}
        installedOnly={false}
        pending={null}
        change={() => {}}
      />,
    );
  try {
    await setLanguage("ru");
    expect(render(item)).toContain("Установить Счётчик");
    await setLanguage("en");
    const html = render({ ...item, sources: [] });
    expect(html).toContain("Install Chat count");
    expect(html).toContain("disabled");
    expect(html).toContain("Offline");
    const required = render({ ...item, required: true, status: "enabled" });
    expect(required).toContain("Required plugin");
    expect(required).not.toContain('role="switch"');
    expect(required).not.toContain("Disable");
    expect(required).not.toContain("Uninstall");
    const disabled = render({ ...item, status: "disabled" });
    expect(disabled).toContain('role="switch"');
    expect(disabled).toContain('aria-checked="false"');
  } finally {
    await setLanguage(previous);
  }
});

test("commands target exactly one host with the current installation", async () => {
  const dispatch = mock(async () => null);
  const choices: [Installation["status"], Operation][] = [
    ["available", "install"],
    ["disabled", "enable"],
    ["enabled", "disable"],
    ["enabled", "uninstall"],
    ["disabled", "uninstall"],
  ];
  for (const [status, action] of choices) {
    expect(
      await changePlugin(dispatch, { ...item, status }, action),
    ).toBeNull();
    expect(dispatch).toHaveBeenLastCalledWith("mac", {
      plugin: "plugins",
      action,
      payload: { id: "counter" },
    });
  }
  expect(dispatch).toHaveBeenCalledTimes(choices.length);
});

test("a protected, offline or outdated selection never issues an RPC", async () => {
  const dispatch = mock(async () => null);
  const required = { ...item, required: true, status: "enabled" } as const;
  expect(await changePlugin(dispatch, required, "disable")).toBe("protected");
  expect(await changePlugin(dispatch, required, "uninstall")).toBe("protected");
  const sidebar = official.find(({ manifest }) => manifest.id === "chat-list");
  if (!sidebar) throw new Error("Missing optional sidebar");
  expect(
    await changePlugin(dispatch, { ...sidebar, sources: ["mac"] }, "uninstall"),
  ).toBe("protected");
  expect(await changePlugin(dispatch, item, "uninstall")).toBe("unavailable");
  expect(
    await changePlugin(dispatch, { ...item, sources: [] }, "install"),
  ).toBe("offline");
  expect(dispatch).not.toHaveBeenCalled();
});

test("a lost reply never retries on a second machine", async () => {
  const dispatch = mock(async () => Promise.reject("outcome_unknown"));
  expect(await changePlugin(dispatch, item, "install")).toBe("outcome_unknown");
  expect(dispatch).toHaveBeenCalledTimes(1);
});
