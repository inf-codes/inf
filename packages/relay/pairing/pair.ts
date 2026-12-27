import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

type Identity = { id: string; kind: "server" | "phone" };
type Peer = Identity & { token: string; key: string };
type Device = Identity & { group: string; relay: string; peers: Peer[] };

function secret() {
  return randomBytes(32).toString("hex");
}

export function pair(url: string, ids: string[], phoneIds = ["mobile"]) {
  const endpoint = new URL(url);
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname);

  if (
    (endpoint.protocol !== "wss:" && !(local && endpoint.protocol === "ws:")) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.href.includes("?") ||
    endpoint.href.includes("#") ||
    endpoint.pathname !== "/v1/state"
  ) {
    throw new Error(
      "Use wss://your-host/v1/state (ws:// is limited to loopback)",
    );
  }

  const allIds = [...ids, ...phoneIds];
  if (
    !ids.length ||
    !phoneIds.length ||
    allIds.some((id) => !/^[a-z][a-z0-9-]{0,31}$/.test(id)) ||
    new Set([...allIds, "relay"]).size !== allIds.length + 1
  ) {
    throw new Error(
      "Use unique device IDs, e.g. mac server laptop. The name relay is reserved.",
    );
  }

  const group = randomBytes(16).toString("hex");
  const nodes: Device[] = ids.map((id) => ({
    id,
    group,
    kind: "server",
    relay: endpoint.href,
    peers: [],
  }));
  const phones: Device[] = phoneIds.map((id) => ({
    id,
    group,
    kind: "phone",
    relay: endpoint.href,
    peers: [],
  }));
  const devices = [...nodes, ...phones];
  const rooms = [];

  for (const [index, a] of nodes.entries()) {
    for (const b of devices.slice(index + 1)) {
      const left = secret();
      const right = secret();
      const key = secret();

      rooms.push({ left, right });
      a.peers.push({ id: b.id, kind: b.kind, token: left, key });
      b.peers.push({ id: a.id, kind: a.kind, token: right, key });
    }
  }

  const links = phones.map((phone) => {
    const fragment = Buffer.from(JSON.stringify(phone)).toString("base64url");
    const link = `inf.codes://pair#${fragment}`;
    if (link.length > 16_384) throw new Error("Pairing link too long");
    return { id: phone.id, link };
  });

  return { nodes, rooms, links, local };
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    options: { phone: { type: "string", multiple: true } },
    allowPositionals: true,
  });
  const [url = "ws://127.0.0.1:8787/v1/state", ...ids] = positionals;
  const { nodes, rooms, links, local } = pair(
    url,
    ids.length ? ids : ["desktop"],
    values.phone,
  );
  const directory = resolve(".inf.codes.local");

  // Refuse to overwrite any existing group, including an incomplete one.
  mkdirSync(directory, { mode: 0o700 });
  const save = (name: string, content: string) => {
    writeFileSync(resolve(directory, name), `${content}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    console.log(`Created .inf.codes.local/${name}`);
  };

  save("relay.json", JSON.stringify(rooms));
  for (const node of nodes) save(`${node.id}.json`, JSON.stringify(node));
  for (const { id, link } of links) save(`${id}.txt`, link);

  if (local) console.log("Loopback pairing is only for local testing.");
}
