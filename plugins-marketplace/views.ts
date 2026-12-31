import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { artifact, commitPattern, object, only, pluginId, text } from "./model";

function base64(value: unknown) {
  const encoded = text(value, 512);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded)
    throw Error("Invalid view signature encoding");
  return bytes;
}

/** Never execute, import or rebuild the view in the index signing process. */
export function signedViewArtifact(
  manifest: unknown,
  envelope: Uint8Array,
  publisher: string,
  commit: unknown,
) {
  if (!commitPattern.test(text(commit, 40)))
    throw Error("Expected pinned view commit");
  if (envelope.length > 1024 * 1024) throw Error("View exceeds 1 MiB");
  const release = only(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(envelope)),
    ["payload", "signature"],
  );
  const key = createPublicKey({
    type: "spki",
    format: "der",
    key: base64(publisher),
  });
  if (
    key.asymmetricKeyType !== "ec" ||
    key.export({ format: "jwk" }).crv !== "P-256" ||
    typeof release.payload !== "string" ||
    !verify(
      "sha256",
      Buffer.from(release.payload),
      { key, dsaEncoding: "ieee-p1363" },
      base64(release.signature),
    )
  ) {
    throw Error("Invalid view publisher signature");
  }
  const body = only(JSON.parse(release.payload), ["manifest", "js", "css"]);
  const view = object(manifest);
  const id = pluginId(view.id);
  if (
    !id.startsWith("inf.") ||
    !object(view.entries).view ||
    object(view.requires).uiApi !== "^1.0.0" ||
    !isDeepStrictEqual(manifest, body.manifest) ||
    typeof body.js !== "string" ||
    !body.js.trim() ||
    typeof body.css !== "string"
  ) {
    throw Error("Incompatible or mismatched official view");
  }
  const url = `https://raw.githubusercontent.com/inf-codes/inf/${commit}/plugins-marketplace/views/${id}.json`;
  return artifact("view", url, envelope);
}
