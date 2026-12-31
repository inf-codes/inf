import { expect, test } from "bun:test";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode, endpoint, flags, parse } from "./index";

const prefix = ["--profile", "my profile", "plugin"];

test.skipIf(!process.getuid)(
  "rejects an exposed endpoint or an unexpected socket path",
  async () => {
    const profile = await mkdtemp(join(tmpdir(), "inf-cli-test-"));
    const file = join(profile, "endpoint");
    await writeFile(file, "/tmp/other.sock", { mode: 0o600 });
    await expect(endpoint(profile)).rejects.toThrow(
      "Unexpected Core socket path",
    );
    await chmod(file, 0o644);
    await expect(endpoint(profile)).rejects.toThrow("private endpoint file");
  },
);

test("list and info share plugins.list", () => {
  const list = parse([...prefix, "list"]);
  const info = parse([...prefix, "info", "demo"]);
  const plugin = {
    id: "demo",
    version: "0.1.0",
    permissions: [],
    methods: ["call"],
  };
  const frame = JSON.stringify({ id: 1, result: [plugin] });
  expect(list).toEqual({
    profile: "my profile",
    method: "plugins.list",
    params: {},
  });
  expect(decode(list, frame)).toEqual([plugin]);
  expect(decode(info, frame)).toEqual(plugin);
  expect(() => decode(info, '{"id":1,"result":[]}')).toThrow("Unknown plugin");
});

test("flags are strings, --json preserves types", () => {
  const args = [...prefix, "demo", "call"];
  const flags = parse([...args, "--text", "Hello world", "--id", "42"]);
  const typed = parse([...args, "--json", '{"id":42,"nested":[null,false]}']);
  expect(flags.params).toEqual({
    plugin: "demo",
    method: "call",
    params: { text: "Hello world", id: "42" },
  });
  expect(typed.params.params).toEqual({ id: 42, nested: [null, false] });
});

test("schema flags handle kebab-case names, repeated strings and explicit false", () => {
  const schema = {
    properties: {
      archived: { type: "boolean" },
      expectedRevision: { type: "integer" },
      tags: { type: "array" },
    },
    required: [],
  };
  expect(
    flags(schema, [
      "--no-archived",
      "--expected-revision",
      "2",
      "--tags",
      "a",
      "--tags",
      "b",
    ]),
  ).toEqual({ archived: false, expectedRevision: 2, tags: ["a", "b"] });
  for (const args of [
    ["--archived", "--no-archived"],
    ["--no-tags"],
    ["--expected-revision", "1.5"],
    ["--unknown"],
  ])
    expect(() => flags(schema, args)).toThrow();
});

test("invalid arguments fail before opening a socket", () => {
  for (const args of [
    ["--json", "[]"],
    ["--json", "{}", "--key", "value"],
    ["--key"],
    ["--x", "1", "--x", "2"],
    ["--json", "invalid"],
    ["--key", "--text"],
    ["ignored"],
  ]) {
    expect(() => parse([...prefix, "demo", "call", ...args])).toThrow();
  }
});

test("reject other request IDs and surface Core failures", () => {
  const cmd = parse([...prefix, "list"]);
  expect(() => decode(cmd, '{"id":2,"result":[]}')).toThrow("Unexpected");
  expect(() =>
    decode(
      cmd,
      '{"id":1,"error":{"code":"denied","message":"Missing permission"}}',
    ),
  ).toThrow("Missing permission");
});
