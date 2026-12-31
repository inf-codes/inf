import {
  definePlugin,
  integer,
  PluginError,
} from "@inf.codes/plugin-sdk/server";
import {
  roles,
  type SavedTheme,
  validLibrary,
} from "@inf.codes/plugin-sdk/themes";

const key = { scope: "profile", key: "library" } as const;

function library(value: unknown): SavedTheme[] {
  if (!validLibrary(value))
    throw new PluginError(
      "invalid_params",
      "Expected up to 256 palettes with unique theme IDs and names.",
    );
  return value;
}

// Display order matters. JSON property order may change in transit.
function unchanged(saved: SavedTheme[], next: SavedTheme[]) {
  return (
    saved.length === next.length &&
    saved.every((item, index) => {
      const other = next[index];
      return (
        item.id === other.id &&
        item.name === other.name &&
        item.installedAs === other.installedAs &&
        roles.every((role) => item.colors[role] === other.colors[role])
      );
    })
  );
}

export default definePlugin((ctx) => {
  async function list() {
    const saved = await ctx.values.get(key);
    return {
      revision: saved?.revision ?? 0,
      themes: saved ? library(saved.value) : [],
    };
  }

  ctx.rpc.handle("list", list);
  ctx.rpc.handle("replace", async (input) => {
    const expectedRevision = integer(input, "expectedRevision");
    const themes = library(input.themes);
    const current = await list();
    // A stale request conflicts even when another device wrote the same data.
    if (current.revision !== expectedRevision)
      throw new PluginError("revision_conflict", "Theme library was changed.");
    if (unchanged(current.themes, themes)) return current;
    const saved = await ctx.values.set({
      ...key,
      value: themes,
      expectedRevision,
    });
    return { revision: saved.revision, themes };
  });
});
