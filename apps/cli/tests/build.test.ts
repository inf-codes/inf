import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createClient } from "@inf.codes/plugin-sdk/rpc";
import { buildPackage } from "../src/build";

test("the example builds to portable server and React bundles with shared UI dependencies", async () => {
  const { manifest, server, app } = await buildPackage(
    resolve(import.meta.dir, "../../../examples/chat-count"),
  );
  expect(manifest.id).toBe("chat-count");
  expect(server).toContain("module.exports");
  expect(server).toContain("chats");
  expect(app).toContain("@inf.codes/ui/components/button");
  expect(app).toContain("react");
  expect(server).not.toContain("require(");
});

test("the RPC client rejects invalid credentials before making a request", () => {
  expect(() => createClient({ port: 0, token: "a".repeat(64) })).toThrow();
  expect(() => createClient({ port: 1234, token: "bad" })).toThrow();
});

test("a standalone folder needs no workspace SDK and must match its reviewed manifest", async () => {
  const example = resolve(import.meta.dir, "../../../examples/chat-count");
  const root = await mkdtemp(resolve(tmpdir(), "inf-codes-"));
  const directory = resolve(root, "Мой плагин");
  await mkdir(directory);
  for (const file of ["inf.codes.plugin.json", "app.tsx", "server.ts"])
    await copyFile(resolve(example, file), resolve(directory, file));
  const file = Bun.file(resolve(directory, "inf.codes.plugin.json"));
  const manifest = await file.text();
  const digest = new Bun.CryptoHasher("sha256").update(manifest).digest("hex");
  expect(await buildPackage(directory, digest)).toEqual(
    await buildPackage(example),
  );
  await Bun.write(resolve(root, "private.ts"), "export default 1");
  await Bun.write(
    file,
    JSON.stringify({ ...JSON.parse(manifest), app: "../private.ts" }),
  );
  await expect(buildPackage(directory, digest)).rejects.toMatchObject({
    code: "changed",
  });
  await expect(buildPackage(directory)).rejects.toMatchObject({
    code: "entry",
  });
});
