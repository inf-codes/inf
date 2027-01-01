import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { unzipSync } from "fflate";
import { packIsolated } from "../../../packages/ui-runtime/isolated-pack";
import { createArchive, type Example, sources } from "../lib/starter";

const examples = resolve(import.meta.dir, "../examples");
const directory = resolve(examples, "scratchpad");

async function build(path: string) {
  const sdk: Record<string, string> = {};
  for (const file of ["server", "files", "resources"]) {
    sdk[file] = await Bun.file(
      resolve(import.meta.dir, `../../../packages/plugin-sdk/src/${file}.ts`),
    ).text();
  }
  return JSON.parse(await packIsolated(path, sdk));
}

test("all downloads match their examples and compile as isolated folders", async () => {
  const temp = await mkdtemp(join(tmpdir(), "inf-docs-"));
  for (const name of Object.keys(sources) as Example[]) {
    const archive = unzipSync(await createArchive(name, examples));
    const files: Record<string, string> = sources[name];
    expect(Object.keys(archive).sort()).toEqual(
      Object.keys(files)
        .map((file) => `${name}/${file}`)
        .sort(),
    );
    for (const [file, source] of Object.entries(files)) {
      const bytes = archive[`${name}/${file}`];
      expect(bytes).toEqual(await Bun.file(resolve(examples, source)).bytes());
      await Bun.write(join(temp, name, file), bytes);
    }
    const { manifest, js, server } = await build(join(temp, name));
    expect(manifest.id).toBe(`example.${name}`);
    expect(js.length).toBeGreaterThan(0);
    expect(Boolean(server)).toBe("server.ts" in files);
    if (name === "notes") expect(manifest.migrations).toHaveLength(2);
  }
}, 15000);

test("the edits from both translations produce the same installable update", async () => {
  const source = unzipSync(await createArchive("scratchpad", examples));
  expect(Object.keys(source).sort()).toEqual([
    "scratchpad/plugin.json",
    "scratchpad/server.ts",
    "scratchpad/style.css",
    "scratchpad/ui.tsx",
  ]);
  const edit = async (suffix: string) => {
    const mdx = await Bun.file(
      resolve(import.meta.dir, `../content/docs/tutorial/edit${suffix}.mdx`),
    ).text();
    const blocks = Array.from(
      mdx.matchAll(/```(?:tsx|css) title="(.+)"\n([\s\S]+?)\n```/g),
      ([, file, code]) => [file, code],
    );
    expect(blocks.map(([file]) => file)).toEqual(["ui.tsx", "style.css"]);
    return Object.fromEntries(blocks);
  };
  const snippets = await edit("");
  expect(snippets).toEqual(await edit(".en"));
  const temp = await mkdtemp(join(tmpdir(), "inf-lesson-"));
  const anchor = "</button>\n      {error &&";
  for (const [name, bytes] of Object.entries(source)) {
    let text = new TextDecoder().decode(bytes);
    if (name === "scratchpad/ui.tsx") {
      expect(text).toContain(anchor);
      text = text.replace(
        anchor,
        `</button>\n${snippets["ui.tsx"]}\n      {error &&`,
      );
    } else if (name === "scratchpad/style.css")
      text += `\n${snippets["style.css"]}\n`;
    else if (name === "scratchpad/plugin.json")
      text = text.replace('"version": "1.0.0"', '"version": "1.0.1"');
    await Bun.write(join(temp, name), text);
  }
  const { manifest, js, css } = await build(join(temp, "scratchpad"));
  expect(manifest).toMatchObject({
    id: "example.scratchpad",
    version: "1.0.1",
  });
  expect(js).toContain("Reset draft");
  expect(css).toContain("margin-inline-start");
});

test("the folder compiler builds Scratchpad and its server protects stale drafts", async () => {
  const { manifest, server, js, css } = await build(directory);
  expect(manifest.id).toBe("example.scratchpad");
  expect(js).toContain("Scratchpad");
  expect(css).toContain("textarea");
  const { default: invoke } = await import(
    `data:text/javascript;base64,${Buffer.from(server).toString("base64")}`
  );
  const host = globalThis as {
    __infCall?: (method: string, raw: string) => string;
  };
  const original = host.__infCall;
  let row: { revision: number; value: string } | null = null;
  try {
    host.__infCall = (method, raw) => {
      const input = JSON.parse(raw);
      expect(input).toMatchObject({ scope: "profile", key: "note" });
      if (method === "values.set") {
        const revision = row?.revision ?? 0;
        if (input.expectedRevision !== revision) {
          return JSON.stringify({
            ok: false,
            error: {
              code: "revision_conflict",
              message: "Note has changed",
            },
          });
        }
        row = { value: input.value, revision: revision + 1 };
      } else expect(method).toBe("values.get");
      return JSON.stringify({ ok: true, value: row });
    };
    expect(await invoke("load", {})).toEqual({ value: "", revision: 0 });
    const first = { value: "Hello", revision: 1 };
    expect(await invoke("save", { body: " Hello ", revision: 0 })).toEqual(
      first,
    );
    await expect(
      invoke("save", { body: "stale", revision: 0 }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    await expect(
      invoke("save", { body: " ", revision: 1 }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect(await invoke("load", {})).toEqual(first);
  } finally {
    host.__infCall = original;
  }
});
