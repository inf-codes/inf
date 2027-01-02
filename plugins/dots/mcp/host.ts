import {
  type PluginContext,
  PluginError,
  requestCompanion,
} from "@inf.codes/plugin-sdk/server";
import { record, ticket } from "../protocol.ts";

const device = { set: "dots", key: "mcp" };
function stale(): never {
  throw new PluginError(
    "revision_conflict",
    "The Inf connection changed. Reconnect ChatGPT in Settings.",
  );
}

export async function deviceRevision(ctx: PluginContext, revision: number) {
  const saved = await ctx.secrets.status(device);
  if (!saved.configured || saved.revision !== revision) stale();
}

export async function proveDevice(
  ctx: PluginContext,
  nonce: unknown,
  binding: string,
  resume?: number,
) {
  if (!ticket(nonce)) stale();
  const saved = await ctx.secrets.status(device);
  if (resume !== undefined && (!saved.configured || saved.revision !== resume))
    stale();
  const result = await requestCompanion<{ status: number; body: unknown }>({
    secret: { ...device, revision: saved.revision },
    input: { nonce, binding, resume: resume !== undefined },
  });
  const proof = result.body;
  const revision = resume ?? result.secretRevision;
  if (result.status !== 200) stale();
  if (
    !revision ||
    revision !== (resume ?? saved.revision + 1) ||
    !record(proof) ||
    !ticket(proof.key) ||
    typeof proof.signature !== "string" ||
    !/^[\w-]{86}$/.test(proof.signature)
  )
    stale();
  return { key: proof.key, signature: proof.signature, revision };
}
