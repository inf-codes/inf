import type {
  LocalViews,
  PluginMetadata,
  PluginRequirement,
  Snapshot,
} from "@inf.codes/ui-runtime";
import marketplace from "../../plugins-marketplace/marketplace.json";
import {
  type Repository,
  type RepositoryMetadata,
  repositoryUrl,
} from "./repositories";

type View = ReturnType<LocalViews["list"]>[number];
export const directory = marketplace.plugins;

// Core omits disabled community servers from snapshots. Both adding and
// removing an ID require a fresh offer, including its rollback metadata.
export function serverSelection(plugins: Snapshot["plugins"]) {
  return JSON.stringify(
    plugins
      .filter(({ id, unified }) => !unified && !id.startsWith("inf."))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ id, version, enabled }) => [id, version, enabled !== false]),
  );
}

export type Catalog = {
  configured?: boolean;
  official?: Snapshot["official"];
  revision: number;
  plugins: {
    id: string;
    name: string;
    version: string;
    description: string;
    source: string;
    publisher: string;
    permissions: string[];
    installed: string | null;
    enabled: boolean;
    rollback?: { version: string; permissions: string[] } | null;
    repository?: string;
    commit?: string | null;
  }[];
};
type Package = {
  kind: "Interface" | "Server" | "Interface + Server";
  version: string;
  publisher: string;
  permissions: string[];
  serverPermissions?: string[];
  installed: boolean;
  enabled: boolean;
  required: boolean;
};
type Link = {
  kind: "Repository";
  installed: false;
  repository: string;
  version?: string;
  publisher?: string;
  permissions?: string[];
  viewPermissions?: string[];
  enabled?: never;
  required?: never;
};
export type Entry = PluginMetadata &
  (Package | Link) & {
    id: string;
    title: string;
    blocked?: PluginRequirement;
    waiting?: boolean;
    category: string;
    description: string;
    source: "Community" | "Official" | "Built-in" | "Local";
    view?: View;
    offer?: Catalog["plugins"][number];
    repository?: string;
    commit?: string | null;
  };

function bundledSource(id: string, url: string) {
  return `${url}/tree/main/plugins/${id.slice(4)}`;
}

function readmeLink(repository: string, path?: string) {
  if (!path?.split("/").every((part) => /^[\w-][\w. -]*$/.test(part))) return;
  return `${repository.replace("/tree/main/", "/blob/main/")}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export function entries(
  views: View[],
  server: Snapshot["plugins"],
  catalog?: Catalog,
  repositories: readonly Repository[] = directory,
  remote: ReadonlyMap<string, RepositoryMetadata> = new Map(),
) {
  const merged = new Map<string, Entry>();
  const unified = new Map(
    server
      .filter((plugin) => plugin.unified)
      .map((plugin) => [plugin.id, plugin]),
  );
  const links = new Map(
    repositories.map(({ id, repository }) => [id, repositoryUrl(repository)]),
  );
  const offers = new Map(
    catalog?.plugins
      .filter(
        (item) => item.source === "community" && !item.id.startsWith("inf."),
      )
      .map((item) => [item.id, item]),
  );

  function add(
    data: Snapshot["plugins"][number] | View,
    view?: View,
    offer?: Entry["offer"],
  ) {
    const { id } = data;
    const backend = unified.get(id);
    const combined = !!view?.unified || !!backend;
    const serverPermissions = combined
      ? (view?.serverPermissions ?? backend?.permissions ?? [])
      : undefined;
    // A folder has no verified relationship to a repository with the same ID.
    const official = data.official && id.startsWith("inf.");
    const url = view?.isolated
      ? undefined
      : official
        ? "https://github.com/inf-codes/inf"
        : links.get(id);
    const builtin = url && id.startsWith("inf.");
    const repository = builtin
      ? bundledSource(id, url)
      : (repositoryUrl(offer?.repository) ?? url);
    // Installed manifests and signed offers own their versions, permissions
    // and actions. A public directory entry only adds presentation fields.
    const extra = url && url === repository ? remote.get(id) : undefined;
    merged.set(id, {
      id,
      waiting: catalog?.official?.waiting?.includes(id),
      blocked: view?.blocked,
      title: data.name || offer?.name || extra?.name || id,
      description:
        data.description ||
        offer?.description ||
        extra?.description ||
        (view?.blocked
          ? "Available with a newer version of Inf."
          : "Available on the selected computer."),
      publisher:
        offer?.publisher ||
        data.author ||
        extra?.author ||
        (official ? "inf.codes" : "Local"),
      category:
        data.category || extra?.category || (offer ? "Community" : "Other"),
      usage: data.usage || extra?.usage,
      keywords: data.keywords ?? extra?.keywords,
      icon: data.icon?.startsWith("ph:")
        ? data.icon
        : (extra?.icon ?? data.icon),
      screenshots: extra?.screenshots ?? data.screenshots,
      readme:
        builtin && repository
          ? readmeLink(repository, data.readme)
          : extra?.readme,
      kind: combined ? "Interface + Server" : view ? "Interface" : "Server",
      source: official
        ? "Official"
        : builtin
          ? "Built-in"
          : offer || extra
            ? "Community"
            : "Local",
      version: offer?.installed ?? data.version,
      permissions: combined ? (view?.permissions ?? []) : data.permissions,
      serverPermissions,
      required:
        !!backend?.required ||
        (view?.required ?? (!offer && data.required !== false)),
      installed: view?.installed ?? (!offer || !!offer.installed),
      enabled: offer?.enabled ?? data.enabled !== false,
      view,
      offer,
      repository,
      commit: offer?.commit,
    });
  }
  for (const view of views) add(view, view);
  for (const plugin of server)
    if (!merged.has(plugin.id))
      add(
        plugin,
        undefined,
        plugin.unified ? undefined : offers.get(plugin.id),
      );
  for (const blocked of catalog?.official?.blocked ?? []) {
    const { id } = blocked;
    if (!id.startsWith("inf.")) continue;
    const active = merged.get(id);
    if (active) {
      active.blocked = blocked;
      continue;
    }
    merged.set(id, {
      id,
      title: blocked.name || id,
      kind: blocked.kind,
      version: blocked.version,
      blocked,
      source: "Official",
      publisher: blocked.author || "inf.codes",
      category: blocked.category || "Other",
      icon: blocked.icon,
      description:
        blocked.description || "Available with a newer version of Inf.",
      permissions: [],
      installed: false,
      enabled: false,
      required: false,
      repository: bundledSource(id, "https://github.com/inf-codes/inf"),
    });
  }
  for (const offer of offers.values())
    if (!merged.has(offer.id)) add(offer, undefined, offer);
  for (const [id, repository] of links) {
    if (!repository || merged.has(id) || id.startsWith("inf.")) continue;
    const meta = remote.get(id);
    merged.set(id, {
      id,
      repository,
      kind: "Repository",
      source: "Community",
      installed: false,
      title: meta?.name || id,
      description: meta?.description || repository.slice("https://".length),
      publisher: meta?.author,
      category: meta?.category || "Community",
      usage: meta?.usage,
      icon: meta?.icon,
      keywords: meta?.keywords,
      readme: meta?.readme,
      screenshots: meta?.screenshots,
      version: meta?.version,
      permissions: meta?.permissions,
      viewPermissions: meta?.viewPermissions,
    });
  }
  return [...merged.values()];
}

export const sorts = [
  "Default",
  "Name A–Z",
  "Name Z–A",
  "Enabled first",
  "Disabled first",
] as const;
export type Filters = {
  query: string;
  category: string;
  sort: (typeof sorts)[number];
  installed: boolean;
};
export const initial: Filters = {
  query: "",
  category: "",
  sort: "Default",
  installed: false,
};

export function search(all: Entry[], filters: Filters) {
  const words = filters.query.toLocaleLowerCase().trim().split(/\s+/);
  const results = all.filter((item) => {
    if (
      (filters.installed && !item.installed) ||
      (filters.category && item.category !== filters.category)
    )
      return false;
    const text = [
      item.id,
      item.title,
      item.description,
      item.kind,
      item.source,
      item.publisher,
      item.category,
      item.usage,
      item.keywords?.join(" "),
    ]
      .join(" ")
      .toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
  const grouped = new Map<string, Entry[]>();
  for (const item of results) {
    const group = grouped.get(item.category) ?? [];
    group.push(item);
    grouped.set(item.category, group);
  }
  for (const group of grouped.values())
    group.sort((a, b) => {
      const alpha = a.title.localeCompare(b.title);
      const active = Number(!!b.enabled) - Number(!!a.enabled);
      switch (filters.sort) {
        case "Enabled first":
          return active || alpha;
        case "Disabled first":
          return -active || alpha;
        case "Name Z–A":
          return -alpha;
        case "Name A–Z":
          return alpha;
        default:
          return (
            Number(!!b.blocked) - Number(!!a.blocked) ||
            Number(!!b.view?.candidate) - Number(!!a.view?.candidate) ||
            alpha
          );
      }
    });
  return [...grouped].sort(([a], [b]) => a.localeCompare(b));
}
