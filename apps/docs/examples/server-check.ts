import assert from "node:assert/strict";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import {
  newProfile,
  productionCatalog,
  root,
  start,
} from "../../core/tests/harness";

const folder = join(root, "examples/chat-search");
const { server } = await readPlugin(folder);
if (!server) throw new Error("Missing server entry in plugin.json");

const profile = newProfile();
const catalog = join(profile, "plugins.json");
const plugin = await buildServer(folder, server);
await Bun.write(
  catalog,
  JSON.stringify([...(await Bun.file(productionCatalog).json()), plugin]),
);

const core = start(profile, catalog, {
  ...process.env,
  INF_DISABLE_PROVIDER_DISCOVERY: "1",
  INF_OFFICIAL_CATALOG: "off",
});
try {
  await core.open("Review the SDK");
  await core.open("Plan a trip");
  const matches = await core.plugin(plugin.manifest.id, "find", {
    query: "sdk",
  });
  assert.deepEqual(matches, ["Review the SDK"]);
  console.log(JSON.stringify(matches));
} finally {
  await core.stop();
}
