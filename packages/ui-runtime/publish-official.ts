import { createPublicKey, verify } from "node:crypto";
import { join, resolve } from "node:path";

// Use the Git data API so neither the checkout nor signing material can be
// included in the public branch. The ref moves only after both blobs exist.
const branch = "plugins-v1";
const ref = `refs/heads/${branch}`;
function api(path: string, method = "GET", data?: object) {
  const result = Bun.spawnSync(
    [
      "gh",
      "api",
      "--hostname",
      "github.com",
      "--method",
      method,
      `repos/inf-codes/inf/${path}`,
      ...(data ? ["--input", "-"] : []),
    ],
    { stdin: data ? Buffer.from(JSON.stringify(data)) : "ignore" },
  );
  if (result.exitCode) throw Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

const [directory, mode, extra] = Bun.argv.slice(2);
if (!directory || extra || (mode !== "--check" && mode !== "--publish"))
  throw Error("Pass the signed catalog directory and --check or --publish");
const dir = resolve(directory);
const index = await Bun.file(join(dir, "index.json")).text();
const key = createPublicKey({
  key: Buffer.from(
    (await Bun.file(join(import.meta.dir, "publisher.pub")).text()).trim(),
    "base64",
  ),
  format: "der",
  type: "spki",
});
function readIndex(text: string) {
  const { payload, signature } = JSON.parse(text);
  if (
    !verify(
      "sha256",
      Buffer.from(payload),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64"),
    )
  )
    throw Error("Index does not match the production publisher");
  const { format, revision, size, sha256 } = JSON.parse(payload);
  if (
    format !== "inf.codes.plugins.v1" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 16 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw Error("Invalid distribution index");
  return { revision, size, sha256 };
}
const { revision, size, sha256 } = readIndex(index);
const name = `${sha256}.json`;
const body = await Bun.file(join(dir, name)).text();
if (
  Buffer.byteLength(body) !== size ||
  new Bun.CryptoHasher("sha256").update(body).digest("hex") !== sha256
)
  throw Error("Distribution does not match the signed index");
const refs: { ref: string; object: { sha: string } }[] = api(
  `git/matching-refs/heads/${branch}`,
);
const parent = refs.find((entry) => entry.ref === ref)?.object.sha;
if (parent) {
  const previous = api(`contents/index.json?ref=${parent}`);
  const current = readIndex(Buffer.from(previous.content, "base64").toString());
  if (current.revision >= revision)
    throw Error("Increase the catalog revision");
}
if (mode === "--check") {
  console.log(
    `Verified revision ${revision} for ${branch}. No files uploaded.`,
  );
} else {
  const tree = [
    ["index.json", index],
    [name, body],
  ].map(([path, content]) => ({
    path,
    mode: "100644",
    type: "blob",
    sha: api("git/blobs", "POST", { content, encoding: "utf-8" }).sha,
  }));
  const base = parent && api(`git/commits/${parent}`).tree.sha;
  const snapshot = api("git/trees", "POST", { tree, base_tree: base });
  const commit = api("git/commits", "POST", {
    message: `Official plugins ${revision}`,
    tree: snapshot.sha,
    parents: parent ? [parent] : [],
  });
  if (parent) api(`git/${ref}`, "PATCH", { sha: commit.sha, force: false });
  else api("git/refs", "POST", { ref, sha: commit.sha });
  console.log(`Published official plugins ${revision} at ${commit.sha}`);
}
