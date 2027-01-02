import { expect } from "bun:test";
import { join } from "node:path";
import { newProfile, start, target } from "./harness";

type Server = ReturnType<typeof start>;
export async function eventually(predicate: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return;
    await Bun.sleep(50);
  }
  throw Error("Condition not reached");
}
export async function cluster(
  run: (owner: Server, peer: Server) => Promise<void>,
  plugins?: string,
) {
  const relay = join(
    target,
    "debug",
    process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
  );
  const proc = Bun.spawn([relay, "serve", "127.0.0.1:0"], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const url = new TextDecoder()
    .decode((await proc.stdout.getReader().read()).value)
    .trim();
  const a = newProfile(),
    b = newProfile();
  const command = Bun.spawnSync([
    relay,
    "provision",
    url,
    `node:desk=${a}`,
    `node:laptop=${b}`,
  ]);
  expect(command.exitCode).toBe(0);
  const owner = start(a, plugins),
    peer = start(b, plugins);
  try {
    expect((await peer.call("network.list")).relayUrl).toBe(url);
    await eventually(
      async () => (await owner.call("network.list")).peers[0].online,
    );
    expect((await owner.call("network.list")).relayConnected).toBe(true);
    await run(owner, peer);
  } finally {
    await owner.stop();
    await peer.stop();
    proc.kill();
    await proc.exited;
  }
}
