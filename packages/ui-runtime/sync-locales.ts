import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chatDefaults } from "@inf.codes/ui/components/chat-locale";
import distribution from "./distribution.json";
import { readLocales, translationTag } from "./isolated-pack";

const bundled = new Map(
  Object.entries(distribution.views).map(([id, name]) => [
    join(import.meta.dir, "../../plugins", name),
    id,
  ]),
);

// Existing files may be nested or split into namespaces. Compile them first
// so e.g. menu.es.json and { "menu": { ... } } are treated identically.
export function syncLocale(folder: string, language: string, check = false) {
  const tag = translationTag(language);
  const placeholders = new Set<string>();
  const catalog = readLocales(folder, undefined, (lang, key) => {
    if (lang === tag) placeholders.add(key);
  });
  if (!catalog) return [];
  // Bundled views use the original English phrase as the key in "ui".
  // Third-party plugins can choose any scheme, even within that namespace.
  const id = bundled.get(resolve(folder));
  const inlineEnglish = tag === "en" && !!id;
  const shell = id === distribution.root;
  if (shell) {
    for (const [language, messages] of Object.entries(chatDefaults)) {
      catalog[language] = { ...messages, ...catalog[language] };
    }
  }
  const keys = new Set(
    Object.values(catalog).flatMap((messages) => Object.keys(messages)),
  );
  const categories = new Intl.PluralRules(tag).resolvedOptions()
    .pluralCategories;
  const expected = new Set<string>();
  for (const key of keys) {
    if (
      inlineEnglish &&
      (key.startsWith("ui.") || (shell && key.startsWith("agents.")))
    )
      continue;
    const plural = /^(.*)\.(zero|one|two|few|many|other)$/.exec(key);
    if (
      plural &&
      keys.has(plural[1] + ".other") &&
      ["zero", "one", "two", "few", "many"].some((category) =>
        keys.has(plural[1] + "." + category),
      )
    ) {
      for (const category of categories)
        expected.add(plural[1] + "." + category);
    } else expected.add(key);
  }
  const missing = [...expected]
    .filter((key) => !Object.hasOwn(catalog[tag] ?? {}, key))
    .sort();
  if (check || !missing.length) return missing;

  const dir = join(folder, "locales");
  const file =
    readdirSync(dir).find(
      (name) => name.toLowerCase() === tag.toLowerCase() + ".json",
    ) ?? tag + ".json";
  const path = join(dir, file);
  // readLocales has already validated every JSON file with the confined reader.
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1))
    throw Error("Invalid translation file");
  const output: Record<string, unknown> = stat
    ? JSON.parse(readFileSync(path, "utf8"))
    : Object.create(null);
  let changed = false;
  for (const key of missing) {
    if (placeholders.has(key) || Object.hasOwn(output, key)) continue;
    Object.defineProperty(output, key, { value: null, enumerable: true });
    changed = true;
  }
  if (changed)
    writeFileSync(path, JSON.stringify(output, null, 2) + "\n", {
      flag: stat ? "w" : "wx",
    });
  return missing;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const check = args.includes("--check");
  const [language, folder, extra] = args.filter((v) => v !== "--check");
  if (!language || extra)
    throw Error(
      "Usage: bun run i18n:sync <language> [plugin folder] [--check]",
    );
  const tag = translationTag(language);
  const folders = folder ? [resolve(folder)] : bundled.keys();
  let total = 0;
  for (const path of folders) {
    const missing = syncLocale(path, tag, check);
    if (!missing.length) continue;
    total += missing.length;
    console.log(`${path} · ${missing.length} missing`);
  }
  console.log(`${tag} · ${total} missing translations`);
  if (total && check) process.exitCode = 1;
}
