import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode, folder, generate } from "../catalog";
import { type Fetch, inspectRelease } from "../importer";
import { candidate, serverManifest, sourceRecord } from "../model";
import {
  approve,
  publicKey,
  signBytes,
  verifyBytes,
  verifyReview,
} from "../review";

const source = {
  repository: "https://github.com/alice/example-notes",
  manifest: "dist/plugin.json",
};
const revision = "c".repeat(40);
const api = "https://api.github.com/repos/alice/example-notes";
const raw = `https://raw.githubusercontent.com/alice/example-notes/${revision}/dist`;
const manifest = {
  id: "alice.notes",
  version: "1.2.0",
  permissions: ["db.own", "rpc:inf.notes/list"],
  methods: ["list"],
  entries: { server: "server.js" },
};
const server = 'throw new Error("DO NOT RUN THIS"); export default () => {}';

function mock() {
  const responses = new Map<string, Response>([
    [
      api,
      Response.json({
        owner: { login: "Alice" },
        full_name: "Alice/example-notes",
        description: "A notebook",
        private: false,
        archived: false,
      }),
    ],
    [
      api + "/releases/latest",
      Response.json({ tag_name: "v1.2.0", draft: false, prerelease: false }),
    ],
    [api + "/commits/v1.2.0", Response.json({ sha: revision })],
    [raw + "/plugin.json", Response.json(manifest)],
    [raw + "/server.js", new Response(server)],
  ]);
  const calls: string[] = [];
  const request: Fetch = async (url, options) => {
    expect(options.method).toBe("GET");
    expect(options.redirect).toBe("error");
    expect(options.credentials).toBe("omit");
    calls.push(url);
    const response = responses.get(url);
    if (!response) throw Error(`Unexpected request: ${url}`);
    return response;
  };
  return { responses, calls, request };
}

function keypair() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return { pem, key: publicKey(pem) };
}

test("read-only import resolves the release once and hashes pinned bytes without running JS", async () => {
  const { calls, request } = mock();
  const { entry } = await inspectRelease(source, undefined, request);
  expect(calls).toEqual([
    api,
    api + "/releases/latest",
    api + "/commits/v1.2.0",
    raw + "/plugin.json",
    raw + "/server.js",
  ]);
  expect(entry.id).toBe("alice.notes");
  expect(entry.commit).toBe(revision);
  expect(entry.artifacts[1]).toEqual({
    kind: "server",
    url: raw + "/server.js",
    bytes: Buffer.byteLength(server),
    sha256: new Bun.CryptoHasher("sha256").update(server).digest("hex"),
  });
  const pinned = mock();
  await inspectRelease(source, revision, pinned.request);
  expect(pinned.calls).toEqual([api, raw + "/plugin.json", raw + "/server.js"]);
});

test("reject non-GitHub links, path traversal, branches and reserved publishers before fetching", async () => {
  const { calls, request } = mock();
  for (const repository of [
    "https://github.com@bad.test/alice/repo",
    "http://github.com/alice/repo",
    "https://github.com/inf/test",
    "https://github.com/alice/repo/tree/main",
    "https://github.com/alice/repo?x",
  ]) {
    await expect(
      inspectRelease({ repository }, revision, request),
    ).rejects.toThrow();
  }
  for (const path of [
    "../plugin.json",
    "https://bad.test/plugin.json",
    "sub/%2e%2e/plugin.json",
    "./plugin.json",
    "sub\\plugin.json",
  ]) {
    expect(() => sourceRecord({ ...source, manifest: path })).toThrow();
  }
  await expect(inspectRelease(source, "main", request)).rejects.toThrow();
  expect(calls).toEqual([]);
});

test("bound metadata and bundle downloads and disallow redirects and unresolved imports", async () => {
  for (const [url, value] of [
    [
      api,
      Response.json({
        owner: { login: "bob" },
        full_name: "alice/example-notes",
        private: false,
        archived: false,
      }),
    ],
    [raw + "/plugin.json", Response.json({ ...manifest, id: "inf.notes" })],
    [
      raw + "/server.js",
      new Response("export default 0", {
        headers: { "content-length": "3000000" },
      }),
    ],
    [raw + "/server.js", new Response("x".repeat(1024 * 1024 + 1))],
    [raw + "/server.js", Response.redirect("https://example.test/")],
    [
      raw + "/server.js",
      new Response('import "node:fs"; export default () => {}'),
    ],
  ] as const) {
    const { responses, request } = mock();
    responses.set(url, value);
    await expect(inspectRelease(source, revision, request)).rejects.toThrow();
  }
});

test("only community permissions and closed schemas that Core understands pass review", () => {
  for (const extra of [
    { permissions: ["process.run:sh/script"] },
    { permissions: ["jobs.run"] },
    { permissions: ["provider.run"] },
    { permissions: ["secrets.use:a/b"] },
    { entries: { server: "server.js", view: "ui.js" } },
    { binaries: {} },
    { jobs: {} },
    { builtin: true },
    {
      schemas: {
        list: { type: "object", properties: {}, additionalProperties: true },
      },
    },
    { migrations: [{ version: 2, sql: ["SELECT 1"] }] },
  ]) {
    expect(() => serverManifest(encode({ ...manifest, ...extra }))).toThrow();
  }
});

test("unsigned source is excluded until a trusted reviewer signs the exact release", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inf-marketplace-"));
  const base = join(dir, "plugins-marketplace");
  for (const folder of [
    "plugins",
    "plugins-marketplace/sources",
    "plugins-marketplace/reviews",
  ])
    mkdirSync(join(dir, folder), { recursive: true });
  const record = await inspectRelease(source, revision, mock().request);
  const reviewer = keypair();
  const trust = { maintainer: reviewer.key };
  const write = (file: string, obj: unknown) =>
    writeFileSync(join(base, file), encode(obj));
  write("revision.json", { revision: 3 });
  write("reviewers.json", trust);
  write("sources/alice.notes.json", source);
  expect(generate(base).plugins).toEqual([]);
  expect(() =>
    approve(record, "alice", 6, { alice: reviewer.key }, reviewer.pem),
  ).toThrow();
  expect(() => approve(record, "maintainer", 6, {}, reviewer.pem)).toThrow();
  const signed = approve(record, "maintainer", 6, trust, reviewer.pem);
  write("reviews/alice.notes.json", signed);
  const index = generate(base);
  expect(index.plugins).toEqual([record.entry]);
  expect(encode(index)).toEqual(encode(generate(base)));
  expect(() =>
    verifyReview("alice.notes", source, signed, { maintainer: keypair().key }),
  ).toThrow();
  expect(() =>
    verifyReview(
      "alice.notes",
      { ...source, manifest: "plugin.json" },
      signed,
      trust,
    ),
  ).toThrow();
  signed.approval.candidate.entry.permissions.push("chats.write");
  write("reviews/alice.notes.json", signed);
  expect(() => generate(base)).toThrow("signature");
});

test("approval and index signatures reject changed URLs, bytes, revisions and pins", async () => {
  const record = await inspectRelease(source, revision, mock().request);
  record.entry.artifacts[1].url = record.entry.artifacts[1].url.replace(
    revision,
    "main",
  );
  expect(() => candidate(record)).toThrow("artifact");
  const authority = keypair();
  const data = encode(generate(folder));
  const signature = signBytes(data, authority.pem);
  verifyBytes(data, signature, authority.key);
  expect(() => verifyBytes(data, signature, keypair().key)).toThrow();
  expect(() =>
    verifyBytes(data.subarray(0, data.length - 1), signature, authority.key),
  ).toThrow();
});

test("local catalog includes pinned source bytes and no authority over required plugins", () => {
  const index = generate(folder);
  expect(index.plugins.some((p) => p.id === "inf.workbench")).toBe(true);
  for (const plugin of index.plugins) {
    expect(plugin).not.toHaveProperty("builtin");
    if (plugin.source !== "official") continue;
    for (const a of plugin.artifacts) {
      const bytes = readFileSync(join(folder, "..", a.url));
      expect(bytes.byteLength).toBe(a.bytes);
      expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(
        a.sha256,
      );
    }
  }
});
