import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../plugin-sdk/build";
import { buildView } from "../bundle";
import { type PluginEdit, watchPlugins } from "../watch-plugins";

test("saving a plugin rebuilds only changed parts and recovers after a failed build", async () => {
  const home = mkdtempSync(join(tmpdir(), "inf-watch-"));
  const root = join(home, "plugins");
  const dist = join(home, "dist");
  const dir = join(root, "memory");
  const write = (file: string, text: string) =>
    Bun.write(join(dir, file), text);
  const id = "inf.memory";
  await write(
    "plugin.json",
    JSON.stringify({
      id,
      version: "1.0.0",
      entries: { view: "ui.tsx", style: "style.css", server: "server.ts" },
      permissions: [],
      methods: ["read"],
      viewPermissions: [],
      requires: { uiApi: "^1.0.0", slots: [] },
    }),
  );
  await write(
    "ui.tsx",
    'import {title} from "./nested/title"; export default ui => ui.slots.add("test/v1", () => <div>{title}</div>)',
  );
  await write("nested/title.ts", 'export const title = "initial"');
  await write("style.css", "div { color: red }");
  await write("locales/en.json", '{"save":"Save"}');
  await write("server.ts", 'export {default} from "./nested/read.ts";');
  await write("nested/read.ts", 'export default () => "one"');
  const { server, view } = await readPlugin(dir);
  await buildView(id, dir, view, "{}", { outdir: dist });
  const initial = await buildServer(dir, server);
  const original = await Bun.file(join(dist, `${id}.js`)).text();
  const edits: PluginEdit[] = [];
  const failures: string[] = [];
  const stop = await watchPlugins(
    root,
    dist,
    [initial],
    (edit) => edits.push(edit),
    (folder) => failures.push(folder),
  );
  async function waitFor(check: () => boolean) {
    for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(25);
    expect(check()).toBe(true);
  }
  try {
    expect(failures).toEqual([]);
    expect(edits).toEqual([]);
    await write("dist/generated.js", "irrelevant");
    await write("style.css", "div { padding: 37px }");
    await waitFor(() => edits.length === 1);
    expect(Object.keys(edits[0]).sort()).toEqual(["css", "id"]);
    expect(edits[0].css).toContain("37px");
    await write("nested/title.ts", "export const title = ;");
    await waitFor(() => failures.length > 0);
    expect(edits).toHaveLength(1);
    await write("nested/title.ts", 'export const title = "intermediate"');
    await write("nested/title.ts", 'export const title = "edited"');
    await write("locales/en.json", '{"save":"Changed dictionary"}');
    await write("nested/read.ts", 'export default () => "two"');
    await waitFor(() => edits.some((edit) => !!edit.server && !!edit.js));
    const updated = edits[edits.length - 1];
    expect(updated.id).toBe(id);
    expect(updated.js).toContain("edited");
    expect(updated.js).toContain("Changed dictionary");
    expect(updated.js).not.toContain("intermediate");
    expect(updated.css).toContain("37px");
    expect(updated.server?.manifest.version).toBe("1.0.0");
    expect(updated.server?.source).toContain("two");
    await write("nested/read.ts", 'export default () => "one"');
    await waitFor(() => edits.at(-1)?.server?.source === initial.source);
    expect(edits.at(-1)?.js).toBeUndefined();
    expect(await Bun.file(join(dist, `${id}.js`)).text()).toBe(original);
  } finally {
    stop();
  }
}, 15000);
