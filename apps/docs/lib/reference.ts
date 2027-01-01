import { access, guides } from "./access";
import api from "./api.generated.json";
import { captions, namespaces } from "./captions";

export const sections = {
  ctx: "PluginContext",
  server: "@inf.codes/plugin-sdk/server",
  "ui-runtime": "@inf.codes/ui-runtime",
  tools: "@inf.codes/plugin-sdk/tools",
  acp: "@inf.codes/plugin-sdk/acp",
  themes: "@inf.codes/plugin-sdk/themes",
} as const;
type Section = keyof typeof sections;

export const levels = {
  folder: { ru: "Из папки", en: "Folder" },
  community: { ru: "Пакет сообщества", en: "Community" },
  trusted: { ru: "Доверенный", en: "Trusted" },
};

export function normalize(value: string) {
  return value.toLowerCase().replaceAll("ё", "е").trim();
}

function destination(name: string, path: string) {
  if (name === "ctx.rpc.handle") return `${path}#handle`;
  if (name === "ctx.rpc.call") return `${path}#call`;
  if (name.startsWith("ctx.values.")) return `${path}#values`;
  if (name.startsWith("ctx.db.")) return `${path}#sqlite`;
  return path;
}

function entries(section: Section) {
  return Object.entries(api[section]).map(([name, signature]) => {
    const policy =
      section === "ctx" ? access[name as keyof typeof access] : null;
    const guide =
      section === "ctx"
        ? destination(name, access[name as keyof typeof access][2])
        : (guides[section] as Record<string, string>)[name];
    const label = captions[name as keyof typeof captions];
    const id = section === "ctx" ? name : `${section}-${name}`;
    const keywords = normalize(
      [name, policy?.[1], ...label, signature].join(" "),
    );
    return { section, name, signature, policy, guide, label, id, keywords };
  });
}

const context = entries("ctx");
export const groups = [
  ...Object.entries(namespaces).map(([namespace, title]) => {
    const key = `ctx.${namespace}`;
    return {
      key,
      section: "ctx",
      title,
      entries: context.filter((entry) => entry.name.startsWith(`${key}.`)),
    };
  }),
  ...(Object.keys(sections) as Section[])
    .filter((section) => section !== "ctx")
    .map((section) => {
      const name = sections[section];
      return {
        key: section,
        section,
        title: [name, name],
        entries: entries(section).sort((a, b) =>
          a.name.localeCompare(b.name, "en"),
        ),
      };
    }),
];
const all = groups.flatMap((group) => group.entries);
export const symbolCount = all.length;

export function filterReference(
  query: string,
  section: string,
  channel: string,
) {
  const text = normalize(query).replace(/\(\)$/, "");
  const terms = text.split(/\s+/);
  const phrase =
    terms.length > 1 &&
    all.some(({ label }) =>
      label.some((value) => normalize(value).includes(text)),
    );
  const matches = groups.flatMap((group) => {
    if (section && group.section !== section && group.key !== section)
      return [];
    const entries = group.entries.filter(({ policy, keywords }) => {
      if (channel && !policy) return false;
      const level = policy?.[0];
      if (channel === "folder" && level !== "folder") return false;
      if (channel === "community" && level === "trusted") return false;
      return phrase
        ? keywords.includes(text)
        : terms.every((term) => keywords.includes(term));
    });
    return entries.length ? [{ ...group, entries }] : [];
  });
  return {
    matches,
    count: matches.reduce((n, group) => n + group.entries.length, 0),
  };
}

// A symbol typed in the site search should lead to its declaration. Leave
// generic queries to Fumadocs to avoid burying guides under API entries.
export function symbolResults(query: string, en: boolean) {
  const target = normalize(query).replace(/\(\)$/, "");
  if (target.length < 3) return [];
  return all
    .filter(({ name }) => {
      const symbol = normalize(name);
      return (
        symbol === target ||
        (target.startsWith("ctx.") && symbol.startsWith(target))
      );
    })
    .slice(0, 6)
    .map(({ id, section, label, name }) => ({
      id: `api:${id}`,
      type: "page" as const,
      content: `${name} · ${label[en ? 1 : 0]}`,
      breadcrumbs: [en ? "API reference" : "Справочник API", sections[section]],
      url: `${en ? "/en" : ""}/reference#${id}`,
    }));
}
