import {
  definePlugin,
  integer,
  PluginError,
} from "@inf.codes/plugin-sdk/server";

import { validPreferences } from "./contract.ts";

const storage = { scope: "profile", key: "preferences" } as const;

export default definePlugin((ctx) => {
  async function read() {
    const saved = await ctx.values.get(storage);
    const values = saved ? saved.value : {};
    if (!validPreferences(values, false))
      throw new PluginError("invalid_params", "Invalid stored preferences.");
    return { revision: saved?.revision ?? 0, values };
  }

  ctx.rpc.handle("read", read);
  ctx.rpc.handle("patch", async (input) => {
    const expectedRevision = integer(input, "expectedRevision");
    const changes = input.changes;
    if (!validPreferences(changes, true))
      throw new PluginError("invalid_params", "Invalid preference or value.");
    const current = await read();
    if (current.revision !== expectedRevision)
      throw new PluginError("revision_conflict", "Preferences have changed.");

    const values = { ...current.values };
    let changed = false;
    for (const [key, value] of Object.entries(changes)) {
      if ((values[key] ?? null) === value) continue;
      if (value === null) delete values[key];
      else values[key] = value;
      changed = true;
    }
    if (!changed) return current;
    // The store checks the revision again inside the SQLite transaction.
    const saved = await ctx.values.set({
      ...storage,
      value: values,
      expectedRevision,
    });
    return { revision: saved.revision, values };
  });
});
