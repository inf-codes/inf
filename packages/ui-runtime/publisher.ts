import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Opt-in, local publisher. Only the public key is read by the host build.
const home = resolve(
  process.env.INF_VIEW_KEY_DIR ??
    join(import.meta.dir, "../../.inf.codes.local"),
);
const secret = join(home, "publisher.pem");
const publicFile = join(home, "publisher.pub");

export async function publisher() {
  const file = Bun.file(
    process.env.INF_VIEW_KEY_DIR
      ? publicFile
      : join(import.meta.dir, "publisher.pub"),
  );
  const key = (await file.text()).trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(key))
    throw Error("Invalid publisher public key");
  return key;
}

export async function pack(id: string, value: unknown) {
  const payload = JSON.stringify(value);
  const key = await Bun.file(secret).text();
  const publicKey = createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .toString("base64");
  if (publicKey !== (await publisher()))
    throw Error("Signing key does not match the pinned UI publisher");
  const signature = sign("sha256", Buffer.from(payload), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64");
  const file = join(
    resolve(process.env.INF_VIEW_CATALOG ?? join(home, "catalog")),
    `${id}.json`,
  );
  const envelope = JSON.stringify({ payload, signature });
  if (Buffer.byteLength(envelope) > 1024 * 1024) throw Error("View too large");
  await Bun.write(file, envelope);
  console.log("Signed local release", file);
}

if (import.meta.main) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  writeFileSync(secret, privateKey.export({ format: "pem", type: "pkcs8" }), {
    mode: 0o600,
    flag: "wx",
  });
  writeFileSync(
    publicFile,
    publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    { flag: "wx" },
  );
  console.log("Local publisher ready. Build the client to pin", publicFile);
}
