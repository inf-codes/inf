import { expect, test } from "bun:test";
import {
  getLanguagePreference,
  i18n,
  registerTranslations,
  resolveLanguage,
  setLanguage,
} from "../src";

test("language preference overrides the first supported device locale", () => {
  expect(resolveLanguage("en", ["ru-RU"])).toBe("en");
  expect(resolveLanguage("system", ["fi", "RU-ru", "en"])).toBe("ru");
  expect(resolveLanguage("system", ["en_GB", "ru"])).toBe("en");
  expect(resolveLanguage("system", ["de"])).toBe("en");
});

test("plugins own their dictionaries and switch live", async () => {
  const previous = getLanguagePreference();
  registerTranslations("a", {
    ru: { title: "Привет, {{user}}" },
    en: { title: "Hello, {{user}}" },
  });
  registerTranslations("b", {
    ru: { title: "Другой" },
    en: { title: "Another" },
  });
  try {
    await setLanguage("ru");
    expect(i18n.t("a:title", { user: "Sam" })).toBe("Привет, Sam");
    expect(i18n.t("b:title")).toBe("Другой");
    await setLanguage("en");
    expect(i18n.t("a:title", { user: "Sam" })).toBe("Hello, Sam");
    expect(getLanguagePreference()).toBe("en");
  } finally {
    await setLanguage(previous);
  }
});
