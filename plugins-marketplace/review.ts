import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import {
  type Candidate,
  candidate,
  object,
  only,
  sourceRecord,
  text,
} from "./model";

function base64(input: unknown, bytes: number) {
  const value = text(input);
  const data = Buffer.from(value, "base64");
  if (data.length !== bytes || data.toString("base64") !== value)
    throw Error("Invalid base64 length or encoding");
  return data;
}

export function publicKey(privatePem: string) {
  const key = createPrivateKey(privatePem);
  if (key.asymmetricKeyType !== "ed25519")
    throw Error("Expected an Ed25519 key");
  const { x } = createPublicKey(key).export({ format: "jwk" });
  return Buffer.from(text(x), "base64url").toString("base64");
}

export function privateKey(env: string) {
  const path = process.env[env];
  if (!path) throw Error(`Set ${env} to a private Ed25519 PKCS#8 PEM file`);
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 16384 ||
    (process.platform !== "win32" &&
      ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
  )
    throw Error("Expected a private, regular, owner-only signing key file");
  return readFileSync(path, "utf8");
}

export function signBytes(data: Uint8Array, key: string) {
  publicKey(key);
  return sign(null, data, key).toString("base64");
}

export function verifyBytes(data: Uint8Array, signature: string, key: string) {
  const pinned = createPublicKey({
    format: "jwk",
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: base64(key, 32).toString("base64url"),
    },
  });
  if (!verify(null, data, pinned, base64(signature, 64)))
    throw Error("Invalid Ed25519 signature");
}

type Approval = {
  reviewer: string;
  pull: number;
  candidate: Candidate;
};

function normalize(raw: unknown) {
  const data = only(raw, ["reviewer", "pull", "candidate"]);
  if (
    typeof data.pull !== "number" ||
    !Number.isSafeInteger(data.pull) ||
    data.pull <= 0
  )
    throw Error("Expected PR number");
  const reviewer = text(data.reviewer, 39);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(reviewer)) throw Error("Invalid reviewer");
  const entry = candidate(data.candidate);
  if (entry.entry.publisher === reviewer)
    throw Error("Publisher cannot review their own submission");
  return { reviewer, pull: data.pull, candidate: entry };
}

function pinned(review: Approval, trust: unknown) {
  const keys = object(trust);
  if (!Object.hasOwn(keys, review.reviewer))
    throw Error("Reviewer is not trusted");
  return text(keys[review.reviewer]);
}

function payload(review: Approval) {
  return Buffer.from(JSON.stringify(["inf-marketplace-review-v1", review]));
}

export function approve(
  candidate: unknown,
  reviewer: string,
  pull: number,
  trust: unknown,
  key: string,
) {
  const approval = normalize({ candidate, reviewer, pull });
  if (pinned(approval, trust) !== publicKey(key))
    throw Error("Review key mismatch");
  return { approval, signature: signBytes(payload(approval), key) };
}

export function verifyReview(
  id: string,
  source: unknown,
  review: unknown,
  trust: unknown,
) {
  const record = only(review, ["approval", "signature"]);
  const approval = normalize(record.approval);
  const expected = sourceRecord(source);
  const { source: actual, entry } = approval.candidate;
  if (
    id !== entry.id ||
    actual.repository !== expected.repository ||
    actual.manifest !== expected.manifest
  )
    throw Error("Source changed since approval");
  verifyBytes(
    payload(approval),
    text(record.signature),
    pinned(approval, trust),
  );
  return entry;
}
