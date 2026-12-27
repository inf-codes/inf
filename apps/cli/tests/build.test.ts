import { expect, test } from "bun:test";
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
