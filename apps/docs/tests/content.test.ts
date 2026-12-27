import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createGetUrl } from "fumadocs-core/source";
import { pages } from "../content/docs/meta.json";
import { i18n } from "../lib/i18n";

const directory = new URL("../content/docs/", import.meta.url);
const url = createGetUrl("/", i18n);

test("each help topic has a translation and a place in the sidebar", () => {
  const expected = i18n.languages.flatMap((lang) =>
    pages.map((page) =>
      lang === i18n.defaultLanguage ? `${page}.mdx` : `${page}.${lang}.mdx`,
    ),
  );
  const actual = readdirSync(directory).filter((name) => name.endsWith(".mdx"));
  assert.deepEqual(actual.sort(), expected.sort());
});

for (const lang of i18n.languages) {
  test(`links in ${lang} help stay in that language and point to published topics`, () => {
    const suffix = lang === i18n.defaultLanguage ? ".mdx" : `.${lang}.mdx`;
    const urls = new Set(
      pages.map((page) => url(page === "index" ? [] : [page], lang)),
    );
    assert.ok(urls.has(lang === "ru" ? "/" : "/en"));
    for (const page of pages) {
      const file = page + suffix;
      const text = readFileSync(new URL(file, directory), "utf8");
      for (const [, path] of text.matchAll(/\]\((\/[^#)?\s]*)/g)) {
        assert.ok(urls.has(path), `${file} links to ${path}`);
      }
    }
  });
}
