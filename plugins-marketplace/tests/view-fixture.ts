import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode } from "../catalog";

/** Synthetic publisher and local snapshot. No project signing keys or network. */
export function viewFixture() {
  const root = mkdtempSync(join(tmpdir(), "inf-view-"));
  const base = join(root, "plugins-marketplace");
  const plugin = join(root, "plugins", "chat-list");
  for (const dir of [
    plugin,
    join(base, "sources"),
    join(base, "reviews"),
    join(base, "views"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  const id = "inf.chat-list";
  const commit = "a".repeat(40);
  const manifest = {
    id,
    version: "1.2.0",
    permissions: ["chats.read"],
    requires: { uiApi: "^1.0.0", slots: ["workbench.sidebar/v1"] },
    entries: { view: "ui.tsx", style: "style.css" },
  };
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pub = keys.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const payload = JSON.stringify({
    manifest,
    js: 'throw Error("do not evaluate UI at publication")',
    css: "",
  });
  const signature = sign("sha256", Buffer.from(payload), {
    key: keys.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64");
  const envelope = JSON.stringify({ payload, signature });
  const file = join(base, "views", id + ".json");
  writeFileSync(join(plugin, "plugin.json"), encode(manifest));
  writeFileSync(join(plugin, "ui.tsx"), "export default function Sample() {}");
  writeFileSync(join(plugin, "style.css"), ".sample {}");
  writeFileSync(join(base, "revision.json"), encode({ revision: 2 }));
  writeFileSync(join(base, "reviewers.json"), encode({}));
  writeFileSync(join(base, "view-publisher.pub"), pub);
  writeFileSync(join(base, "views.json"), encode({ [id]: commit }));
  writeFileSync(file, envelope);
  return { base, id, manifest, commit, pub, envelope, file };
}
