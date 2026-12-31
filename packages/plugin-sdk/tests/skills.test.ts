import { expect, test } from "bun:test";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlugin, buildServer, readPlugin } from "../build";

const skillPath = "skills/search/SKILL.md";
const schema = { type: "object", additionalProperties: false, properties: {} };
const manifest = {
  id: "test.skills",
  version: "1.0.0",
  entries: { server: "server.ts" },
  permissions: ["skills.provide"],
  methods: ["search"],
  schemas: { search: schema },
  skills: [skillPath],
};
const instruction =
  "---\nname: search\ndescription: Find items\n---\nLook up items.";
const directory = () =>
  mkdtempSync(join(process.env.BB_THREAD_STORAGE ?? tmpdir(), "skills-"));

async function fixture() {
  const dir = directory();
  await Bun.write(join(dir, "server.ts"), "export default async () => ({})");
  await Bun.write(join(dir, skillPath), instruction);
  return dir;
}

test("the server and signed release compile the same skills without projecting paths or content into the UI", async () => {
  const dir = await fixture();
  const second = "skills/report/SKILL.md";
  await Bun.write(
    join(dir, "plugin.json"),
    JSON.stringify({
      ...manifest,
      entries: { ...manifest.entries, view: "ui.tsx", style: "style.css" },
      requires: { uiApi: "^1.0.0", slots: [] },
      viewPermissions: ["rpc:test.skills/search"],
      skills: [skillPath, second],
    }),
  );
  await Bun.write(
    join(dir, second),
    [
      "---",
      "name: report-results",
      "description: >-",
      "  Find and",
      "  summarize results",
      "method: search",
      "metadata:",
      "  owner: example",
      "compatibility: other tools",
      "---",
      "Report results.",
      "",
      "---",
      "Keep this Markdown rule.",
      "",
    ].join("\r\n"),
  );
  const { server, view } = await readPlugin(dir);
  expect(server.skills).toEqual([skillPath, second]);
  expect(view).not.toHaveProperty("skills");
  expect(view.permissions).toEqual(["rpc:test.skills/search"]);
  const { manifest: compiled } = await buildServer(dir, server);
  expect(compiled.skills).toEqual([
    { name: "search", description: "Find items", body: "Look up items." },
    {
      name: "report-results",
      description: "Find and summarize results",
      method: "search",
      body: "Report results.\n\n---\nKeep this Markdown rule.",
    },
  ]);
  expect(await buildPlugin(dir)).toBe(manifest.id);
  expect(await Bun.file(join(dir, "dist/plugin.json")).json()).toEqual(
    compiled,
  );
  expect(server.skills).toEqual([skillPath, second]);
});

test("instruction-only plugins can export eight skills with no RPC and exact UTF-8 limits", async () => {
  const dir = await fixture();
  const paths = Array.from(
    { length: 8 },
    (_, i) => `skills/guide-${i}/SKILL.md`,
  );
  const description = "é".repeat(256);
  const body = "🧭".repeat(4096);
  for (const [index, path] of paths.entries()) {
    const name = "a".repeat(39) + index;
    await Bun.write(
      join(dir, path),
      `---\nname: ${name}\ndescription: ${description}\n---\n${index ? "Text" : body}`,
    );
  }
  const input = { ...manifest, methods: [], schemas: {}, skills: paths };
  const result = await buildServer(dir, input);
  expect(result.manifest.skills).toHaveLength(8);
  expect(result.manifest.skills?.[0]?.body).toBe(body);
  await expect(
    buildServer(dir, { ...input, skills: [...paths, skillPath] }),
  ).rejects.toThrow("1 to 8");
  await expect(
    buildServer(dir, { ...input, permissions: [], skills: undefined }),
  ).rejects.toThrow("methods");
});

test("only server plugins can provide skills and the grant must match the declarations", async () => {
  const dir = await fixture();
  for (const change of [
    { permissions: [] },
    { skills: undefined },
    { skills: [] },
    { skills: skillPath },
    { entries: { view: "ui.tsx" } },
    { entries: { view: "ui.tsx" }, skills: undefined },
    {
      entries: { server: "server.ts", view: "ui.tsx", style: "style.css" },
      requires: { uiApi: "^1.0.0", slots: [] },
      viewPermissions: ["skills.provide"],
    },
    { tool: { name: "inf_skill_search" } },
    { tool: { name: "INF_SKILL_search" } },
  ]) {
    await Bun.write(
      join(dir, "plugin.json"),
      JSON.stringify({ ...manifest, ...change }),
    );
    await expect(readPlugin(dir)).rejects.toThrow(/skill/i);
  }
});

test("only a regular exported RPC with a closed schema can back a skill", async () => {
  const dir = await fixture();
  for (const method of [
    "provider.run",
    "worker.queue",
    "tool.run",
    "bogus method",
    "search",
  ]) {
    await Bun.write(
      join(dir, skillPath),
      instruction.replace("name: search", `name: search\nmethod: ${method}`),
    );
    const input = {
      ...manifest,
      methods: [method],
      schemas: { [method]: schema },
    };
    if (method !== "search") {
      await expect(buildServer(dir, input)).rejects.toThrow("RPC");
      continue;
    }
    for (const change of [
      { methods: ["other"] },
      { schemas: {} },
      { schemas: { search: null } },
      { schemas: { search: { ...schema, additionalProperties: true } } },
      { tool: { name: "private_tool" } },
      {
        context: { method },
        permissions: ["skills.provide", "context.provide"],
      },
      { admission: { method }, permissions: ["skills.provide", "turns.admit"] },
      {
        queuePolicy: { method },
        permissions: ["skills.provide", "turns.schedule"],
      },
    ]) {
      await expect(buildServer(dir, { ...input, ...change })).rejects.toThrow(
        "RPC",
      );
    }
  }
});

test("reject malformed headers, duplicate names, empty markdown and oversized UTF-8 input", async () => {
  const dir = await fixture();
  const file = join(dir, skillPath);
  const second = "skills/other/SKILL.md";
  await Bun.write(join(dir, second), instruction);
  await expect(
    buildServer(dir, { ...manifest, skills: [skillPath, second] }),
  ).rejects.toThrow("duplicate");
  for (const [bad, reason] of [
    ["# No frontmatter", "frontmatter"],
    ["---\nname: [broken\n---\nBody", "YAML"],
    ["---\n- name\n---\nBody", "fields"],
    [instruction.replace("search", "Search"), "skill name"],
    [instruction.replace("search", "a".repeat(41)), "skill name"],
    [instruction.replace("Find items", "'   '"), "description"],
    [instruction.replace("Find items", "é".repeat(257)), "description"],
    [instruction.replace("Look up items.", " \t\n "), "Markdown"],
    [instruction.replace("Look up items.", "x\0y"), "Markdown"],
    [instruction.replace("Look up items.", "🧭".repeat(4097)), "Markdown"],
    [
      instruction.replace("name:", `metadata: ${"x".repeat(20 * 1024)}\nname:`),
      "20 KiB",
    ],
    [new Uint8Array([0xff, 0xff]), "UTF-8"],
  ] as const) {
    await Bun.write(file, bad);
    await expect(buildServer(dir, manifest)).rejects.toThrow(reason);
  }
});

test("only relative, local SKILL.md files can enter a package", async () => {
  const dir = await fixture();
  for (const path of [
    join(dir, skillPath),
    "C:/skills/SKILL.md",
    "..\\SKILL.md",
    `skills/../${skillPath}`,
    `./${skillPath}`,
    "skills//SKILL.md",
    "skills/search/readme.md",
  ]) {
    await expect(
      buildServer(dir, { ...manifest, skills: [path] }),
    ).rejects.toThrow("relative SKILL.md");
  }
});

test.skipIf(process.platform === "win32")(
  "directory and file symlinks cannot import external instructions",
  async () => {
    const dir = await fixture();
    const outside = directory();
    await Bun.write(join(outside, "SKILL.md"), instruction);
    symlinkSync(outside, join(dir, "linked"));
    symlinkSync(join(outside, "SKILL.md"), join(dir, "SKILL.md"));
    for (const path of ["linked/SKILL.md", "SKILL.md"]) {
      await expect(
        buildServer(dir, { ...manifest, skills: [path] }),
      ).rejects.toThrow("symlinks");
    }
  },
);

test("Inf Control ships delegate as instructions and keeps its private tool", async () => {
  const dir = join(import.meta.dir, "../../../plugins/inf-control");
  const { server, view } = await readPlugin(dir);
  const { manifest } = await buildServer(dir, server);
  expect(view).not.toHaveProperty("skills");
  expect(manifest.tool?.name).toBe("inf_control");
  expect(manifest.skills).toHaveLength(1);
  const skill = manifest.skills?.[0];
  expect(skill?.name).toBe("delegate");
  expect(skill?.body).toContain("inf_control");
  expect(skill).not.toHaveProperty("method");
});
