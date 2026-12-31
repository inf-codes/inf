import { lstatSync } from "node:fs";
import manifest from "../plugin.json";

export function provision(url: string) {
  const target = new URL(url);
  const host = target.hostname;
  if (
    url !== `https://${host}/v1/dots` ||
    !host.includes(".") ||
    host.length > 253 ||
    host
      .split(".")
      .some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
    /\.(?:local|localhost|invalid|test|example|\d+)$/.test(host)
  ) {
    throw Error("Pin a canonical public HTTPS DNS address ending in /v1/dots.");
  }
  const { binaries: _local, ...common } = manifest as typeof manifest & {
    binaries?: unknown;
  };
  return {
    ...common,
    usage:
      "Save a gateway token as dots/token in Settings → Secrets on the host computer. Load your directory and choose a Dot in Settings → Dots.",
    entries: { ...common.entries, server: "gateway/server.ts" },
    permissions: [
      ...new Set([
        ...common.permissions.filter(
          (permission) => !permission.startsWith("process.run:"),
        ),
        "http.direct",
        "http.request:dots",
        "secrets.use:dots/token",
      ]),
    ],
    http: {
      dots: {
        url,
        method: "POST",
        authorization: { set: "dots", key: "token" },
      },
    },
  };
}

if (import.meta.main) {
  if (Bun.argv.length !== 3)
    throw Error("Supply one gateway URL, without credentials.");
  const file = `${import.meta.dir}/../plugin.json`;
  if (!lstatSync(file).isFile()) throw Error("Expected a regular plugin.json");
  const pinned = provision(Bun.argv[2]);
  await Bun.write(file, `${JSON.stringify(pinned, null, 2)}\n`);
  console.log("Pinned Dots gateway", pinned.http.dots.url);
}
