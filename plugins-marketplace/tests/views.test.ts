import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { encode, generate } from "../catalog";
import { signedViewArtifact } from "../views";
import { viewFixture } from "./view-fixture";

test("official view hashes exact envelope bytes and binds publisher, manifest and commit", () => {
  const view = viewFixture();
  const index = generate(view.base);
  const release = index.plugins[0].artifacts.find((a) => a.kind === "view");
  expect(release).toEqual({
    kind: "view",
    url: `https://raw.githubusercontent.com/inf-codes/inf/${view.commit}/plugins-marketplace/views/${view.id}.json`,
    bytes: Buffer.byteLength(view.envelope),
    sha256: new Bun.CryptoHasher("sha256").update(view.envelope).digest("hex"),
  });
  const bytes = Buffer.from(view.envelope);
  expect(() =>
    signedViewArtifact(view.manifest, bytes, viewFixture().pub, view.commit),
  ).toThrow("signature");
  expect(() =>
    signedViewArtifact(
      { ...view.manifest, version: "1.2.1" },
      bytes,
      view.pub,
      view.commit,
    ),
  ).toThrow("mismatched");
  expect(() =>
    signedViewArtifact(view.manifest, bytes, view.pub, "main"),
  ).toThrow("commit");
  writeFileSync(view.file, view.envelope.replace("chats.read", "chats.write"));
  expect(() => generate(view.base)).toThrow("signature");
  writeFileSync(
    join(view.base, "views.json"),
    encode({ "alice.other": view.commit }),
  );
  expect(() => generate(view.base)).toThrow("Unknown official view");
});
