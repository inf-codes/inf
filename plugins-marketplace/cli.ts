import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encode, folder, generate, json, read } from "./catalog";
import { inspectRelease } from "./importer";
import { object, text } from "./model";
import {
  approve,
  privateKey,
  publicKey,
  signBytes,
  verifyBytes,
} from "./review";

const path = join(folder, "marketplace.json");
const signature = path + ".sig";
const usage = `bun plugins-marketplace/cli.ts import <repo-url> [--manifest path] [--commit sha]
bun plugins-marketplace/cli.ts approve <candidate.json> --reviewer name --pull number
bun plugins-marketplace/cli.ts generate | check | sign | verify`;

function flags(args: string[], names: string[]) {
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i];
    if (!names.includes(option) || options.has(option) || !args[i + 1])
      throw Error(usage);
    options.set(option, args[i + 1]);
  }
  return options;
}

function write(file: string, data: Uint8Array | string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1))
    throw Error("Refusing to overwrite an unsafe path");
  writeFileSync(file, data);
}

async function main(args: string[]) {
  const [command, input, ...rest] = args;
  if (command === "import" && input) {
    const opts = flags(rest, ["--manifest", "--commit"]);
    const record = await inspectRelease(
      { repository: input, manifest: opts.get("--manifest") },
      opts.get("--commit"),
    );
    process.stdout.write(encode(record));
    return;
  }
  if (command === "approve" && input) {
    const opts = flags(rest, ["--reviewer", "--pull"]);
    process.stdout.write(
      encode(
        approve(
          json(input),
          text(opts.get("--reviewer")),
          Number(opts.get("--pull")),
          json(join(folder, "reviewers.json")),
          privateKey("MARKETPLACE_REVIEW_KEY_FILE"),
        ),
      ),
    );
    return;
  }
  if (args.length !== 1) throw Error(usage);
  if (command === "--help") {
    console.log(usage);
    return;
  }
  if (command === "verify") {
    verifyBytes(
      read(path),
      read(signature).toString("utf8").trim(),
      // biome-ignore lint/suspicious/noUndeclaredEnvVars: standalone verification never runs as a cached Turbo task
      text(process.env.MARKETPLACE_PUBLIC_KEY),
    );
    console.log("Verified marketplace signature");
    return;
  }
  const index = generate();
  const data = encode(index);
  if (data.length > 1024 * 1024)
    throw Error("Index exceeds the 1 MiB Core limit");
  if (command === "generate") {
    if (
      lstatSync(signature, { throwIfNoEntry: false }) &&
      !read(path).equals(data)
    ) {
      const previous = object(json(path)).revision;
      if (typeof previous !== "number" || index.revision <= previous)
        throw Error("Increment revision before changing a published catalog");
    }
    write(path, data);
  } else if (command === "sign" || command === "check") {
    if (!data.equals(read(path)))
      throw Error("Stale marketplace index. Run generate first.");
    if (command === "sign") {
      const pem = privateKey("MARKETPLACE_SIGNING_KEY_FILE");
      const signed = signBytes(data, pem);
      verifyBytes(data, signed, publicKey(pem));
      write(signature, signed + "\n");
      console.log("Ed25519 public key", publicKey(pem));
    }
  } else throw Error(usage);
  console.log(
    `Marketplace revision ${index.revision}, ${index.plugins.length} entries`,
  );
}

if (import.meta.main) {
  try {
    await main(Bun.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Marketplace command failed",
    );
    process.exitCode = 1;
  }
}
