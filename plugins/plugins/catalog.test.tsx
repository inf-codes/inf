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
import {
  changePlugin,
  type Operation,
  repository,
  search,
  sections,
  withCommunity,
} from "./catalog";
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

test("sections use the filter categories, including listings that share a publisher name", () => {
  const entries = [item, ...official];
  for (const [locale, category] of [
    ["ru", "Общение"],
    ["en", "Communication"],
  ]) {
    const groups = sections(search(entries, locale, "", false), locale);
    const names = groups.map((group) => group.category);
    expect(names).toEqual(
      [...new Set(names)].sort((a, b) => a.localeCompare(b, locale)),
    );
    const ids = groups.flatMap((group) =>
      group.results.map(({ entry }) => entry.manifest.id),
    );
    expect(ids.sort()).toEqual(
      entries.map(({ manifest }) => manifest.id).sort(),
    );
    const mixed = groups.find((group) => group.category === category);
    expect(mixed?.results.map(({ entry }) => entry.manifest.id).sort()).toEqual(
      ["chat-list", "counter"],
    );
    expect(mixed?.results).toEqual(
      search(entries, locale, "", false, { category }),
    );
  }
  expect(repository(item)).toBeUndefined();
  expect(repository(official[0])?.code).toBe(
    `https://github.com/inf-codes/inf/tree/main/plugins/${official[0].manifest.id}`,
  );
});

test("local packages without listings remain discoverable by category", () => {
  const local = { ...item, listing: undefined };
  const category = "Без категории";
  const results = search([local, ...official], "ru", "", false, {
    category,
    uncategorized: category,
  });
  expect(sections(results, "ru")).toEqual([
    {
      category,
      results: [
        {
          entry: local,
          category,
          title: item.manifest.title,
          description: undefined,
          tags: [],
        },
      ],
    },
  ]);
});

test("community cards share filters, never shadow an owner and keep unapproved code out of the running catalog", () => {
  const offer = {
    id: "counter",
    version: "1.2.0",
    title: "Count chats",
    description: "Count open conversations",
    category: "Tools",
    tags: ["reports"],
    source: `https://raw.githubusercontent.com/example/counter/${"1".repeat(40)}/plugin.json`,
    sha256: "a".repeat(64),
  };
  const installed = new Map(
    official.map((entry) => [entry.manifest.id, entry]),
  );
  const entries = withCommunity(installed, [offer, { ...offer, id: "chats" }]);
  expect(entries.size).toBe(installed.size + 1);
  expect(entries.get("chats")).toBe(installed.get("chats"));
  expect(installed.has(offer.id)).toBe(false);
  const [hit] = search(entries.values(), "en", "example reports", false, {
    category: "Tools",
  });
  expect(hit.title).toBe(offer.title);
  expect(hit.entry).not.toHaveProperty("sources");
  expect(hit.entry).not.toHaveProperty("digest");
  expect(search(entries.values(), "en", "example reports", true)).toBeEmpty();
  for (const [language, category] of [
    ["ru", "Инструменты"],
    ["en", "Tools"],
  ]) {
    const results = search(entries.values(), language, "", false, { category });
    expect(sections(results, language)).toEqual([{ category, results }]);
    expect(results.map(({ entry }) => entry.manifest.id).sort()).toEqual([
      "browser",
      "counter",
      "terminal",
    ]);
  }
  expect(repository(hit.entry)).toEqual({
    owner: "example",
    url: "https://github.com/example/counter",
    code: `https://github.com/example/counter/tree/${"1".repeat(40)}`,
  });
  const catalog = new Map([[offer.id, item]]);
  expect(withCommunity(catalog, [offer]).get(offer.id)).toBe(item);
  const current = {
    ...item,
    manifest: { ...item.manifest, version: "1.1.0" },
    status: "disabled",
    digest: "b".repeat(64),
    listing: {
      marketplace: "inf-community",
      source: "https://github.com/example/counter",
      description: "Counts chats",
      category: "Tools",
      tags: [],
    },
  } satisfies Installation;
  catalog.set(offer.id, current);
  const merged = withCommunity(catalog, [offer]);
  expect(search(merged.values(), "en", "counter", true)).toMatchObject([
    { entry: { ...current, offer } },
  ]);
  expect(current).not.toHaveProperty("offer");
  expect(
    withCommunity(catalog, [{ ...offer, version: "1.0.0" }]).get(offer.id),
  ).toBe(current);
  expect(
    withCommunity(catalog, [{ ...offer, version: "1.1.0" }]).get(offer.id)
      ?.offer?.version,
  ).toBe("1.1.0");
  expect(repository(current)?.code).toBe(current.listing?.source);
  expect(
    repository({
      ...current,
      listing: {
        ...current.listing,
        source: "https://github.com.example.org/user/counter",
      },
    }),
  ).toBeUndefined();
  expect(
    withCommunity(catalog, [
      { ...offer, source: offer.source.replace("/example/", "/other/") },
    ]).get(offer.id),
  ).toBe(current);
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
