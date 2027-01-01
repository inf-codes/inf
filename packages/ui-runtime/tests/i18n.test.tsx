import { expect, test } from "bun:test";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThinkingShimmer } from "@inf.codes/ui/agents/loading-states/thinking-shimmer";
import { renderToStaticMarkup } from "react-dom/server";
import { readLocales } from "../isolated-pack";
import {
  Client,
  Registry,
  Runtime,
  Slot,
  translator,
  useI18n,
  type View,
} from "../src";
import { fallbackTags, localeTag } from "../src/i18n";
import { syncLocale } from "../sync-locales";

function fixture() {
  const folder = mkdtempSync(
    join(process.env.BB_THREAD_STORAGE ?? tmpdir(), "inf-language-"),
  );
  function write(name: string, value: unknown) {
    return Bun.write(
      join(folder, "locales", `${name}.json`),
      JSON.stringify(value),
    );
  }
  return { folder, write };
}

test("per-key fallback follows language, script, region and English before using the caller's default", () => {
  expect(localeTag("ZH-hant-hk-u-nu-hanidec")).toBe("zh-Hant-HK");
  expect(localeTag("system")).toBeUndefined();
  expect(localeTag("bad/tag")).toBeUndefined();
  expect(fallbackTags("zh-Hant-HK")).toEqual([
    "zh-Hant-HK",
    "zh-Hant",
    "zh",
    "en",
  ]);
  const t = translator(
    {
      en: { "form.help": "Help {{name}}", "form.empty": "Empty" },
      zh: { "form.empty": "空" },
      "zh-Hant": { "form.exit": "關閉" },
      "zh-Hant-HK": { "form.title": "標題" },
    },
    "zh-Hant-HK",
    "form",
  );
  expect([
    t("title"),
    t("exit"),
    t("empty"),
    t("help", { name: "{x} <b>" }),
  ]).toEqual(["標題", "關閉", "空", "Help {x} <b>"]);
  expect(t("unknown", { defaultValue: "Welcome {name}", name: "Ada" })).toBe(
    "Welcome Ada",
  );
  expect(t("toString")).toBe("toString");
  expect(t("help")).toBe("Help {{name}}");
});

test("plural rules use the language of the actual message, numbers use the selected locale", () => {
  const t = translator(
    {
      ru: {
        "n.one": "{count} файл",
        "n.few": "{count} файла",
        "n.many": "{count} файлов",
        "n.other": "{count} файла",
      },
      en: { "fallback.one": "one", "fallback.other": "{count} items" },
    },
    "ru-RU",
  );
  expect(t("n", { count: 21 })).toBe("21 файл");
  expect(t("n", { count: 2 })).toBe("2 файла");
  expect(t("n", { count: 5 })).toBe("5 файлов");
  expect(t("n", { count: 1.5 })).toBe("1,5 файла");
  expect(t("fallback", { count: 21 })).toBe("21 items");
  expect(t("fallback", { count: 5400 })).toBe(
    `${new Intl.NumberFormat("ru-RU").format(5400)} items`,
  );
});

test("the marketplace supplies every update count form in English and Russian", () => {
  const folder = join(import.meta.dir, "../../../plugins/marketplace");
  for (const locale of ["en", "ru"])
    expect(syncLocale(folder, locale, true)).toEqual([]);
  const t = translator(readLocales(folder) ?? {}, "ru-RU", "ui");
  expect([1, 2, 5, 21].map((count) => t("updateCount", { count }))).toEqual([
    "Доступно 1 обновление.",
    "Доступно 2 обновления.",
    "Доступно 5 обновлений.",
    "Доступно 21 обновление.",
  ]);
});

test("nested slots use their owner's translations, and enable, rollback and removal update the available languages", () => {
  const registry = new Registry("shell");
  const client = new Client(async () => null);
  const render = () =>
    renderToStaticMarkup(<Runtime registry={registry} client={client} />);
  function Label() {
    const { t } = useI18n();
    return <span>{t("title")}</span>;
  }
  registry.register("shell", (ui) => {
    ui.i18n.register({ en: { title: "Shell" } });
    ui.slots.add("app.root/v1", () => (
      <>
        <Label />
        <Slot name="test.slot" context={{}} />
      </>
    ));
  });
  const view =
    (name: string, extra: string): View =>
    (ui) => {
      ui.i18n.register({
        en: { title: name },
        [extra]: { "navigation.info": extra },
      });
      ui.slots.add("test.slot", Label);
    };
  const remove = registry.register("test.owner", view("Original", "ja"));
  const languages = () => registry.language.snapshot().languages;
  expect(render()).toBe("<span>Shell</span><span>Original</span>");
  expect(languages()).toEqual(["en", "ja"]);
  registry.language.setLanguage("ja");
  expect(registry.language.snapshot().locale).toBe("ja");
  expect(() => registry.language.setLanguage("../es")).toThrow(
    "Invalid language tag",
  );
  registry.language.setLanguage("system");
  const undo = registry.replace("test.owner", view("Replacement", "pt"));
  expect(languages()).toEqual(["en", "pt"]);
  expect(render()).toContain("Replacement");
  expect(registry.language.menuLabel("test.owner/info", "Info", "pt-BR")).toBe(
    "pt",
  );
  expect(registry.language.menuLabel("shell/info", "Info", "pt-BR")).toBe(
    "Info",
  );
  expect(() =>
    registry.replace("test.owner", (ui) => {
      ui.i18n.register({ de: { title: "Andere" } });
      throw Error("failed setup");
    }),
  ).toThrow("failed setup");
  expect(languages()).toEqual(["en", "pt"]);
  undo();
  expect(languages()).toEqual(["en", "ja"]);
  expect(render()).toContain("Original");
  registry.setEnabled("test.owner", false);
  expect(languages()).toEqual(["en"]);
  expect(render()).toBe("<span>Shell</span>");
  registry.setEnabled("test.owner", true);
  expect(languages()).toEqual(["en", "ja"]);
  remove();
  expect(languages()).toEqual(["en"]);
});

test("the workbench translates shared chat controls for all views without sibling overrides", () => {
  const registry = new Registry("shell");
  const client = new Client(async () => null);
  registry.register("shell", (ui) => {
    ui.i18n.register({ fr: { "agents.loadingStates.thinking": "Réflexion…" } });
    ui.slots.add("app.root/v1", () => <Slot name="chat" context={{}} />);
  });
  registry.register("test.example", (ui) => {
    ui.i18n.register({ fr: { "agents.loadingStates.thinking": "Other text" } });
    ui.slots.add("chat", () => <ThinkingShimmer />);
  });
  const render = () =>
    renderToStaticMarkup(<Runtime registry={registry} client={client} />);
  registry.language.setLanguage("fr-CA");
  expect(render()).toContain("Réflexion…");
  registry.language.setLanguage("ru-RU");
  expect(render()).toContain("Думает…");
  const missing = syncLocale(
    join(import.meta.dir, "../../../plugins/workbench"),
    "ja",
    true,
  );
  expect(missing).toContain("agents.loadingStates.thinking");
});

test("sync preserves existing translations and namespaces, ignoring null placeholders until filled", async () => {
  const { folder, write } = fixture();
  await write("en", {
    page: { header: "Home", body: "Body" },
    "files.one": "One",
    "files.other": "Many",
  });
  await write("actions.en", { save: "Save" });
  await write("actions.ru", { save: "Сохранить" });
  await write("ru", { page: { header: "Главная" } });
  const missing = [
    "files.few",
    "files.many",
    "files.one",
    "files.other",
    "page.body",
  ];
  expect(syncLocale(folder, "ru", true)).toEqual(missing);
  const output = Bun.file(join(folder, "locales", "ru.json"));
  expect(await output.json()).toEqual({ page: { header: "Главная" } });
  expect(syncLocale(folder, "ru")).toEqual(missing);
  const previous = await output.text();
  expect(await output.json()).toMatchObject({
    page: { header: "Главная" },
    "page.body": null,
  });
  syncLocale(folder, "ru");
  expect(await output.text()).toEqual(previous);
  expect(readLocales(folder)?.ru).toEqual({
    "page.header": "Главная",
    "actions.save": "Сохранить",
  });
  syncLocale(folder, "ja");
  expect(readLocales(folder)?.ja).toBeUndefined();
  const ja = Bun.file(join(folder, "locales", "ja.json"));
  expect(await ja.json()).toEqual({
    "actions.save": null,
    "files.other": null,
    "page.body": null,
    "page.header": null,
  });
  await write("ja", { ...(await ja.json()), "page.header": "ホーム" });
  const catalog = readLocales(folder);
  expect(translator(catalog ?? {}, "ja-JP", "page")("header")).toBe("ホーム");
  expect(translator(catalog ?? {}, "ja-JP", "page")("body")).toBe("Body");
  expect(() => syncLocale(folder, "../x")).toThrow();
});

test("sync leaves unfinished nested and namespaced keys in their original files", async () => {
  const { folder, write } = fixture();
  await write("de", { title: "Notizen", menu: { save: "Speichern" } });
  await write("ui.de", { cancel: "Abbrechen" });
  await write("en", { title: "Notes", menu: { save: null } });
  await write("ui.en", { cancel: null });
  expect(syncLocale(folder, "en")).toEqual(["menu.save", "ui.cancel"]);
  expect(await Bun.file(join(folder, "locales/en.json")).json()).toEqual({
    title: "Notes",
    menu: { save: null },
  });
  await write("ui.en", { cancel: "Cancel" });
  expect(syncLocale(folder, "en", true)).toEqual(["menu.save"]);
  expect(readLocales(folder)?.en).toEqual({
    title: "Notes",
    "ui.cancel": "Cancel",
  });
});

test("the compiler accepts over 128 language files without a hard-coded locale list", async () => {
  const { folder, write } = fixture();
  for (let n = 0; n < 135; n++)
    await write(`en-${String(n).padStart(3, "0")}`, { title: String(n) });
  expect(Object.keys(readLocales(folder) ?? {})).toHaveLength(135);
});

test("translation files reject duplicate flattened keys, invalid language tags, non-strings and links", async () => {
  const dup = fixture();
  await dup.write("ru", { buttons: { ok: "OK" } });
  await dup.write("buttons.ru", { ok: "Принять" });
  expect(() => readLocales(dup.folder)).toThrow("duplicate");
  for (const [name, value] of [
    ["invalid_tag", { ok: "OK" }],
    ["system", { ok: "OK" }],
    ["en", { ok: 1 }],
    ["en", ["one"]],
  ] as const) {
    const { folder, write } = fixture();
    await write(name, value);
    expect(() => readLocales(folder)).toThrow();
  }
  const link = fixture();
  await link.write("en", { ok: "OK" });
  symlinkSync(
    join(link.folder, "locales", "en.json"),
    join(link.folder, "locales", "de.json"),
  );
  expect(() => syncLocale(link.folder, "de")).toThrow();
});
