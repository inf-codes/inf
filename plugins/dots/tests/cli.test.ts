import { expect, test } from "bun:test";
import { chmod, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { account, execute } from "../gateway/cli";
import manifest from "../plugin.json";
import { companion } from "../service";

const config = {
  account: "acct",
  user: "person",
  access: "synthetic-cli-access",
  base: "https://upstream.example.org/dots/",
};
const directory = { op: "directory" };

test.skipIf(process.platform === "win32")(
  "the companion accepts only an owner-private account file, without links or extra fields",
  async () => {
    const root = await realpath(Bun.env.BB_THREAD_STORAGE ?? tmpdir());
    const home = join(root, `inf-dots-test-${crypto.randomUUID()}`);
    const path = join(home, ".config/inf/dots.json");
    await Bun.write(path, JSON.stringify(config));
    await chmod(path, 0o644);
    await expect(account(home)).rejects.toThrow();
    await chmod(path, 0o600);
    expect(await account(home)).toEqual(config);
    await symlink(home, `${home}-redirect`);
    await expect(account(`${home}-redirect`)).rejects.toThrow();
    await Bun.write(path, JSON.stringify({ ...config, extra: "unexpected" }));
    await chmod(path, 0o600);
    await expect(account(home)).rejects.toThrow();
  },
);

test("the one-shot process accepts only Dots messages and blocks upstream credential echoes", async () => {
  const calls: string[] = [];
  let name = "Robin";
  async function transport(url: string, init: RequestInit) {
    calls.push(url);
    expect(new Headers(init.headers).get("Authorization")).toBe(
      `Bearer ${config.access}`,
    );
    expect(init.redirect).toBe("error");
    if (url.endsWith("/check"))
      return Response.json({
        accounts: [{ id: config.account, structure: "personal" }],
      });
    return Response.json({
      items: [
        { id: "one", messaging_room_id: "1".repeat(32), display_name: name },
      ],
    });
  }
  const run = (input: unknown) => execute(input, async () => config, transport);
  expect(await run({ ...directory, base: "https://example.org/" })).toEqual({
    status: 400,
    body: null,
  });
  expect(
    await execute(
      directory,
      async () => ({ ...config, base: "http://example.org/" }),
      transport,
    ),
  ).toEqual({ status: 412, body: null });
  expect(calls).toEqual([]);
  expect(await run(directory)).toMatchObject({
    status: 200,
    body: { dots: [{ name }] },
  });
  name = config.access;
  expect(await run(directory)).toEqual({ status: 502, body: null });
  expect(
    await execute(
      directory,
      async () => config,
      async () => {
        throw Error(config.access);
      },
    ),
  ).toEqual({ status: 502, body: null });
  expect(
    await run({
      op: "history",
      owner: "another",
      dot: "one",
      room: "1".repeat(32),
    }),
  ).toEqual({ status: 409, body: null });
  expect(calls).toHaveLength(4);
});

test("the local build needs no CLI, manual binary grants or HTTP endpoints", () => {
  if (manifest.entries.server !== "server.ts") return;
  expect(
    manifest.permissions.filter(
      (p) =>
        p.startsWith("http.") ||
        p.startsWith("secrets.") ||
        p.startsWith("process.") ||
        p.startsWith("companion."),
    ),
  ).toEqual([
    "companion.request",
    "companion.interactive",
    "companion.store:dots/account",
    "secrets.use:dots/account",
    "companion.store:dots/mcp",
    "secrets.use:dots/mcp",
  ]);
  expect("binaries" in manifest).toBe(false);
});

test("the packaged handler requires its own binding and the correct RPC or live turn", async () => {
  const secret = { set: "dots", key: "account", value: JSON.stringify(config) };
  const frame = {
    plugin: manifest.id,
    interactive: false,
    method: "refresh",
    turnId: null,
    input: directory,
    secret,
  };
  const turn = "aaaaaaaa-bbbb-4ccc-8ddd-111111111111";
  const address = { owner: "owner", dot: "one", room: "1".repeat(32) };
  const send = { ...address, op: "send", text: "Hello", request: turn };
  const calls: string[] = [];
  const transport = async (url: string, init: RequestInit) => {
    calls.push(url);
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).get("Authorization")).toBe(
      `Bearer ${config.access}`,
    );
    return Response.json(
      url.endsWith("/check")
        ? { accounts: [{ id: config.account, structure: "personal" }] }
        : { items: [] },
    );
  };
  for (const change of [
    { secret: null },
    { secret: { ...secret, key: "token" } },
    { method: "status" },
    { turnId: turn },
    { input: { ...address, op: "history" } },
    { input: send },
    { input: send, method: "provider.run", turnId: crypto.randomUUID() },
    { input: { ...address, op: "wait", request: turn, after: "sent" } },
  ]) {
    expect(await companion({ ...frame, ...change }, transport)).toEqual({
      status: 400,
      body: null,
    });
  }
  for (const invalid of [
    { ...config, extra: true },
    { ...config, base: "http://insecure.example/" },
    { ...config, base: "https://user:password@other.example/" },
    { ...config, account: "wrong account" },
    { ...config, access: "bad" },
  ]) {
    expect(
      await companion(
        {
          ...frame,
          secret: { ...secret, value: JSON.stringify(invalid) },
        },
        transport,
      ),
    ).toEqual({ status: 412, body: null });
  }
  expect(calls).toEqual([]);
  expect(await companion(frame, transport)).toMatchObject({
    status: 200,
    body: { dots: [] },
  });
  expect(calls).toHaveLength(2);
});
