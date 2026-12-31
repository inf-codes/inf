import { join, resolve } from "node:path";
import policy from "./distribution.json";

// Signing is explicit. Never use the publisher key in a normal client build.
const catalog = resolve(
  process.env.INF_VIEW_CATALOG ??
    join(import.meta.dir, "../../apps/desktop/dist/catalog"),
);
const ids = Bun.argv.slice(2);
for (const id of ids.length ? ids : Object.keys(policy.views)) {
  if (!Object.hasOwn(policy.views, id))
    throw Error(`Unknown bundled view ${id}`);
  const build = Bun.spawnSync(
    ["bun", "--no-macros", join(import.meta.dir, "build.ts"), "--pack", id],
    {
      env: { ...process.env, INF_VIEW_CATALOG: catalog },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  if (build.exitCode !== 0) throw Error(`Could not sign ${id}`);
}
