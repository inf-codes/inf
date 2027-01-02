import {
  definePlugin,
  integer,
  PluginError,
} from "@inf.codes/plugin-sdk/server";

import { legacyVoiceModel, validPreferences } from "./contract.ts";

const storage = { scope: "profile", key: "preferences" } as const;

export default definePlugin((ctx) => {
  async function read() {
    const saved = await ctx.values.get(storage);
    const values = saved ? saved.value : {};
    if (!validPreferences(values, false))
      throw new PluginError("invalid_params", "Invalid stored preferences.");
    return { revision: saved?.revision ?? 0, values };
  }

  // Older clients reject the entire snapshot on an unknown key or language.
  function project(
    snapshot: Awaited<ReturnType<typeof read>>,
    input: Record<string, unknown>,
  ) {
    const values = { ...snapshot.values };
    if (input.includeLocale !== true) delete values["inf.codes.locale"];
    const key = "inf.codes.voice.model";
    if (input.includeVoiceLanguages !== true && values[key])
      values[key] = legacyVoiceModel(values[key]);
    return { revision: snapshot.revision, values };
  }
  ctx.rpc.handle("read", async (input) => project(await read(), input));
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
    if (!changed) return project(current, input);
    // The store checks the revision again inside the SQLite transaction.
    const saved = await ctx.values.set({
      ...storage,
      value: values,
      expectedRevision,
    });
    return project({ revision: saved.revision, values }, input);
  });
});
