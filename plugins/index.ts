import { type ResourceLanguage, registerTranslations } from "@inf.codes/i18n";
import marketplace from "@inf.codes/marketplace/marketplace.json";
import type { Installation, Plugin } from "@inf.codes/plugin-sdk";
import { BuiltinBinding } from "./binding";

export { CodeSchemeProvider } from "./settings/code-scheme";

export const official: Installation[] = marketplace.plugins.map(
  ({
    source,
    required,
    defaultEnabled,
    category,
    tags,
    description,
    locales,
    ...manifest
  }) => ({
    manifest,
    listing: {
      marketplace: marketplace.name,
      source,
      category,
      tags,
      description,
      locales,
    },
    status: defaultEnabled === false ? "disabled" : "enabled",
    required,
    digest: null,
    revision: 0,
    writer: "",
    sources: [],
  }),
);

export function registerBuiltins(
  components: Record<string, Plugin>,
  resources: Record<string, ResourceLanguage>,
) {
  for (const [path, plugin] of Object.entries(components)) {
    const base = path.slice(0, path.lastIndexOf("/"));
    if (!base.endsWith(`/${plugin.id}`))
      throw new Error(`Plugin ID mismatch in ${path}`);
    const ru = resources[`${base}/locales/ru.json`];
    const en = resources[`${base}/locales/en.json`];
    if (ru && en) registerTranslations(plugin.id, { ru, en });
  }
  return Object.values(components).map((plugin) => ({
    ...plugin,
    Binding: BuiltinBinding,
  }));
}
