import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { access, guides } from "../lib/access";
import api from "../lib/api.generated.json";
import { readReference } from "../scripts/reference";

const docs = resolve(import.meta.dir, "../content/docs");
const repo = resolve(import.meta.dir, "../../..");
const pages = Array.from(
  new Bun.Glob("**/*.mdx").scanSync({ cwd: docs }),
).sort();

test("both translations are complete and reachable through their own navigation", async () => {
  const ru = pages.filter((file) => !file.endsWith(".en.mdx"));
  expect(ru.length).toBeGreaterThan(0);
  expect(pages.filter((file) => file.endsWith(".en.mdx"))).toEqual(
    ru.map((file) => file.replace(/\.mdx$/, ".en.mdx")).sort(),
  );
  for (const suffix of ["", ".en"]) {
    const listed: string[] = [];
    async function walk(dir: string) {
      const meta = await Bun.file(
        resolve(docs, dir, `meta${suffix}.json`),
      ).json();
      for (const name of meta.pages as string[]) {
        if (name.startsWith("---")) continue;
        const path = dir + name;
        if (existsSync(resolve(docs, path))) await walk(`${path}/`);
        else listed.push(`${path}.mdx`);
      }
    }
    await walk("");
    expect(listed.sort()).toEqual(ru);
  }
});

test("internal links, GitHub source paths, JSON and shared code listings resolve", async () => {
  const examples = new Set<string>();
  for (const file of pages) {
    const path = resolve(docs, file);
    const mdx = await Bun.file(path).text();
    const en = file.endsWith(".en.mdx");
    expect(mdx, file).toMatch(/^---\ntitle: ".+"\ndescription: ".+"\n---\n/);
    for (const [, href] of mdx.matchAll(/(?:\]\(|href=")(\/[^"\s)]*)/g)) {
      if (href === "/starter.zip") continue;
      expect(/^\/en(?:\/|$)/.test(href), `${file} → ${href}`).toBe(en);
      const slug =
        href.replace(/^\/(?:en(?:\/|$))?/, "").split("#")[0] || "index";
      expect(pages, `${file} → ${href}`).toContain(
        `${slug}${en ? ".en" : ""}.mdx`,
      );
    }
    for (const [, target] of mdx.matchAll(
      /github\.com\/inf-codes\/inf\/(?:blob|tree)\/main\/([^#)\s]+)/g,
    )) {
      expect(existsSync(resolve(repo, target)), `${file} → ${target}`).toBe(
        true,
      );
    }
    for (const [, block] of mdx.matchAll(/```json[^\n]*\n([\s\S]*?)\n```/g)) {
      expect(() => JSON.parse(block), file).not.toThrow();
    }
    for (const [, name] of mdx.matchAll(/<include [^>]+>([^<]+)<\/include>/g)) {
      const full = resolve(dirname(path), name);
      expect(existsSync(full), `${file} → ${name}`).toBe(true);
      examples.add(full);
    }
  }
  for (const file of new Bun.Glob("**/*.{tsx,ts}").scanSync({
    cwd: resolve(import.meta.dir, "../examples"),
    absolute: true,
  }))
    expect(examples.has(file), file).toBe(true);
});

test("public SDK declarations match the checked-in reference", async () => {
  expect(await readReference(), "Run bun run --cwd apps/docs api:sync").toEqual(
    api,
  );
}, 30000);

test("each named export links to both translations of its guide", () => {
  for (const [section, entries] of Object.entries(guides)) {
    expect(Object.keys(entries).sort()).toEqual(
      Object.keys(api[section as keyof typeof api]).sort(),
    );
    for (const path of new Set(Object.values(entries))) {
      for (const suffix of [".mdx", ".en.mdx"]) {
        expect(pages).toContain(path.slice(1) + suffix);
      }
    }
  }
});

test("every context method has an access rule and usage in both guides", async () => {
  expect(Object.keys(access).sort()).toEqual(Object.keys(api.ctx).sort());
  for (const [name, [, , guide]] of Object.entries(access)) {
    for (const suffix of [".mdx", ".en.mdx"]) {
      const file = guide.slice(1) + suffix;
      expect(await Bun.file(resolve(docs, file)).text(), file).toContain(name);
    }
  }
});
