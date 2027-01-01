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

export async function signPayload(payload: string) {
  const key =
    (!process.env.INF_VIEW_KEY_DIR && process.env.INF_PLUGIN_PUBLISHER_PEM) ||
    (await Bun.file(secret).text());
  const publicKey = createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .toString("base64");
  if (publicKey !== (await publisher()))
    throw Error("Signing key does not match the pinned UI publisher");
  const signature = sign("sha256", Buffer.from(payload), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64");
  return JSON.stringify({ payload, signature });
}

export async function pack(
  id: string,
  value: { manifest: { version: string }; js: string; css: string },
  backend?: { manifest: unknown; source: string },
  destination: "catalog" | "desktop" | "official" = "catalog",
) {
  if (!/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(value.manifest.version))
    throw Error("Expected major.minor.patch for a signed release");
  if (backend && Buffer.byteLength(backend.source) > 1024 * 1024)
    throw Error("Server too large");
  const server = backend ? JSON.stringify(backend) : undefined;
  const serverDigest = server
    ? new Bun.CryptoHasher("sha256").update(server).digest("hex")
    : undefined;
  const payload = JSON.stringify({ ...value, serverDigest });
  const envelope = await signPayload(payload);
  const file = join(
    resolve(process.env.INF_VIEW_CATALOG ?? join(home, "catalog")),
    `${id}.json`,
  );
  if (Buffer.byteLength(envelope) > 1024 * 1024) throw Error("View too large");
  const release = server
    ? JSON.stringify({ view: envelope, server })
    : envelope;
  if (Buffer.byteLength(release) > 5 * 1024 * 1024)
    throw Error("Release too large");
  if (destination === "official") return release;
  if (destination === "desktop") {
    await Bun.write(Bun.stdout, release);
    return;
  }
  await Bun.write(file, release);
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
