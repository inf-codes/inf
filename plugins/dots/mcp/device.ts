import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import { record, ticket } from "../protocol";
import { socket } from "./protocol";

// A fresh key is generated in the packaged companion on each explicit link.
// Only a one-use proof and the public key can cross the plugin RPC boundary.
function payload(nonce: string, resume: boolean) {
  return Buffer.from([socket, resume ? "resume" : "pair", nonce].join("\n"));
}
export function deviceProof(input: unknown, secret: string | null) {
  if (
    !record(input) ||
    !ticket(input.nonce) ||
    typeof input.resume !== "boolean" ||
    typeof input.binding !== "string" ||
    !input.binding ||
    input.binding.length > 768
  )
    throw Error("Invalid link request");
  const saved = input.resume && secret ? JSON.parse(secret) : undefined;
  if (
    input.resume &&
    (!record(saved) ||
      saved.binding !== input.binding ||
      typeof saved.pem !== "string")
  )
    throw Error("Connect ChatGPT again");
  const privateKey = input.resume
    ? createPrivateKey(saved.pem)
    : generateKeyPairSync("ed25519").privateKey;
  if (privateKey.asymmetricKeyType !== "ed25519") throw Error();
  const key = createPublicKey(privateKey).export({ format: "jwk" }).x;
  if (!ticket(key)) throw Error();
  const signature = sign(
    null,
    payload(input.nonce, input.resume),
    privateKey,
  ).toString("base64url");
  return {
    key,
    signature,
    ...(!input.resume && {
      $secret: JSON.stringify({
        binding: input.binding,
        pem: privateKey.export({ format: "pem", type: "pkcs8" }),
      }),
    }),
  };
}

export function verifyDevice(
  nonce: string,
  frame: unknown,
): frame is {
  type: "proof";
  resume: boolean;
  key: string;
  signature: string;
} {
  if (
    !record(frame) ||
    frame.type !== "proof" ||
    !ticket(frame.key) ||
    typeof frame.resume !== "boolean" ||
    typeof frame.signature !== "string" ||
    !/^[\w-]{86}$/.test(frame.signature)
  )
    return false;
  try {
    const key = createPublicKey({
      format: "jwk",
      key: { kty: "OKP", crv: "Ed25519", x: frame.key },
    });
    return verify(
      null,
      payload(nonce, frame.resume),
      key,
      Buffer.from(frame.signature, "base64url"),
    );
  } catch {
    return false;
  }
}
