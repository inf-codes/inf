import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { unzipSync } from "fflate";
import { packIsolated } from "../../../packages/ui-runtime/isolated-pack";
import { createArchive } from "../lib/starter";

const directory = resolve(import.meta.dir, "../examples/scratchpad");

test("the download contains only the four files printed in the tutorial", async () => {
  const archive = unzipSync(
    await createArchive((name) => Bun.file(resolve(directory, name)).bytes()),
  );
  expect(Object.keys(archive).sort()).toEqual([
    "scratchpad/plugin.json",
    "scratchpad/server.ts",
    "scratchpad/style.css",
    "scratchpad/ui.tsx",
  ]);
  for (const [path, bytes] of Object.entries(archive)) {
    expect(bytes).toEqual(
      await Bun.file(resolve(directory, "..", path)).bytes(),
    );
  }
});

test("the folder compiler builds Scratchpad and its server protects stale drafts", async () => {
  const sdk: Record<string, string> = {};
  for (const file of ["server", "files", "resources"]) {
    sdk[file] = await Bun.file(
      resolve(import.meta.dir, `../../../packages/plugin-sdk/src/${file}.ts`),
    ).text();
  }
  const { manifest, server, js, css } = JSON.parse(
    await packIsolated(directory, sdk),
  );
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
