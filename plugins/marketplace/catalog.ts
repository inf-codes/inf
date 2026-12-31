import chat from "@iconify-icons/ph/chat-teardrop-dots";
import bubbles from "@iconify-icons/ph/chats";
import clock from "@iconify-icons/ph/clock";
import cpu from "@iconify-icons/ph/cpu";
import windowIcon from "@iconify-icons/ph/desktop";
import devices from "@iconify-icons/ph/devices";
import files from "@iconify-icons/ph/files";
import folder from "@iconify-icons/ph/folder-open";
import gear from "@iconify-icons/ph/gear";
import list from "@iconify-icons/ph/list-checks";
import notes from "@iconify-icons/ph/notebook";
import box from "@iconify-icons/ph/package";
import pencil from "@iconify-icons/ph/pencil-line";
import plug from "@iconify-icons/ph/plug";
import plus from "@iconify-icons/ph/plus-circle";

import sparkle from "@iconify-icons/ph/sparkle";
import terminal from "@iconify-icons/ph/terminal-window";
import wrench from "@iconify-icons/ph/wrench";
import type { LocalViews, Snapshot } from "@inf.codes/ui-runtime";
import marketplace from "../../plugins-marketplace/marketplace.json";
import { descriptions } from "./descriptions";

type View = ReturnType<LocalViews["list"]>[number];
type Metadata = {
  category: string;
  icon: typeof box;
  usage: string;
  keywords?: string;
};
const groups: Record<string, Metadata> = {
  "inf.chat-list": {
    category: "Chats",
    icon: bubbles,
    usage:
      "Open Chats, filter by computer or project, then pick a conversation. Use the row menu to pin, archive or rename it.",
  },
  "inf.chat-view": {
    category: "Chats",
    icon: chat,
    usage:
      "Open a chat to read its timeline. Use message actions to copy text or quote a reply.",
  },
  "inf.composer": {
    category: "Chats",
    icon: pencil,
    usage:
      "Choose a provider under the message box. Add files or type a prompt, then press Send.",
  },
  "inf.chat-assist": {
    category: "Chats",
    icon: sparkle,
    usage:
      "In Settings → Chat suggestions, enable follow-ups or automatic titles. These may use additional Codex requests.",
  },
  "inf.conversation": {
    category: "Chats",
    icon: chat,
    usage:
      "Send a message, reply to a question or stop a running turn in the open conversation.",
  },
  "inf.provider-notes": {
    category: "Agents",
    icon: notes,
    usage:
      "Choose the notes provider in the message box to write without an agent.",
  },
  "inf.providers": {
    category: "Agents",
    icon: cpu,
    usage:
      "Open Settings → Providers to check local connections and choose a default provider.",
  },
  "inf.projects": {
    category: "Projects",
    icon: folder,
    usage:
      "Choose Open repository in Chats and enter a Git working directory on the selected computer.",
  },
  "inf.files": {
    category: "Projects",
    icon: files,
    usage:
      "Browse a workspace in Files and select Changes to inspect the working tree.",
  },
  "inf.files-view": {
    category: "Projects",
    icon: folder,
    usage:
      "Choose Files, select a workspace, then open a file to edit or view its changes.",
  },
  "inf.automation": {
    category: "Tasks",
    icon: clock,
    usage: "Open Settings → Jobs to run a worker now or schedule it for later.",
  },
  "inf.tasks": {
    category: "Tasks",
    icon: list,
    usage: "Create tasks in a chat. Review their status in Tasks.",
  },
  "inf.tasks-view": {
    category: "Tasks",
    icon: list,
    usage:
      "Open Tasks to browse the active list, filter by chat or restore tasks from the archive.",
  },
  "inf.task-button": {
    category: "Tasks",
    icon: plus,
    usage:
      "Choose Create task in the open chat header and enter a title and priority.",
  },
  "inf.operations": {
    category: "Tasks",
    icon: wrench,
    usage:
      "Open Settings to review background jobs or manage secrets on the local computer.",
  },
  "inf.devices": {
    category: "Workspace",
    icon: devices,
    usage:
      "Choose Devices to connect another computer or phone. Compare both fingerprints before approving.",
  },
  "inf.workbench": {
    category: "Workspace",
    icon: windowIcon,
    usage:
      "Use the navigation bar to switch sections. Drag the sidebar edge to resize it.",
  },
  "inf.marketplace": {
    category: "Workspace",
    icon: plug,
    usage:
      "Browse categories or search by name. Open a card to check permissions and updates.",
  },
  "inf.settings": {
    category: "Workspace",
    icon: gear,
    usage:
      "Select Settings from the navigation bar and open a page contributed by a plugin.",
  },
};

export type Catalog = {
  configured?: boolean;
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
    repository?: string;
    commit?: string | null;
  }[];
};
type Repository = { id: string; repository: string };
const official = "https://github.com/inf-codes/inf";

// The repository directory is a source of links, never of executable offers.
function repositoryLink(id: string, value?: string) {
  if (
    !value ||
    !/^https:\/\/github\.com\/[a-z\d][a-z\d-]*\/[a-z\d_.-]+\/?$/i.test(value)
  )
    return;
  const url = value.replace(/\/$/, "");
  if (url.endsWith("/.") || url.endsWith("/..")) return;
  if (url === official && /^inf\.[a-z0-9-]+$/.test(id))
    return `${official}/tree/main/plugins/${id.slice(4)}`;
  return url;
}

type Package = {
  kind: "Interface" | "Server";
  version: string;
  publisher: string;
  permissions: string[];
  installed: boolean;
  enabled: boolean;
  required: boolean;
};
type Link = {
  kind: "Repository";
  installed: false;
  repository: string;
  version?: never;
  publisher?: never;
  permissions?: never;
  enabled?: never;
  required?: never;
};
export type Entry = Metadata &
  (Package | Link) & {
    id: string;
    title: string;
    description: string;
    source: "Community" | "Built-in" | "Local";
    view?: View;
    offer?: Catalog["plugins"][number];
    repository?: string;
    commit?: string | null;
  };

export function entries(
  views: View[],
  server: Snapshot["plugins"],
  catalog?: Catalog,
  repositories: readonly Repository[] = marketplace.plugins,
) {
  const merged = new Map<string, Entry>();
  const links = new Map(
    repositories.map(({ id, repository }) => [id, repository]),
  );
  const listings = new Map(catalog?.plugins?.map((item) => [item.id, item]));
  function add(
    data: {
      id: string;
      version: string;
      permissions: string[];
      required?: boolean;
      enabled?: boolean;
    },
    view?: View,
    offer?: Entry["offer"],
  ) {
    const { id, version, permissions } = data;
    const listed = offer ?? listings.get(id);
    const meta =
      groups[id] ??
      (id.startsWith("inf.provider-")
        ? {
            category: "Agents",
            icon: terminal,
            usage:
              "Choose this provider in the composer. Review its availability in Settings → Providers.",
          }
        : { category: offer ? "Community" : "Other", icon: box, usage: "" });
    const fallback = descriptions[id];
    merged.set(id, {
      ...meta,
      id,
      title: listed?.name || fallback?.[0] || id,
      description:
        listed?.description ||
        fallback?.[1] ||
        "Available on the selected computer.",
      publisher: listed?.publisher || (fallback ? "inf.codes" : "Local"),
      kind: view ? "Interface" : "Server",
      source: offer ? "Community" : fallback ? "Built-in" : "Local",
      version: offer?.installed ?? version,
      permissions,
      required: view?.required ?? (!offer && data.required !== false),
      installed: !offer || !!offer.installed,
      enabled: offer?.enabled ?? view?.enabled ?? data.enabled !== false,
      view,
      offer,
      repository: repositoryLink(id, listed?.repository || links.get(id)),
      commit: listed?.commit,
    });
  }
  for (const view of views) add(view, view);
  for (const item of server) if (!merged.has(item.id)) add(item);
  for (const offer of catalog?.plugins ?? []) {
    if (
      offer.source !== "community" ||
      merged.get(offer.id)?.view ||
      descriptions[offer.id]
    )
      continue;
    add(server.find((item) => item.id === offer.id) ?? offer, undefined, offer);
  }
  for (const [id, value] of links) {
    if (merged.has(id) || id.startsWith("inf.")) continue;
    const repository = repositoryLink(id, value);
    if (!repository) continue;
    merged.set(id, {
      id,
      title: id,
      kind: "Repository",
      source: "Community",
      category: "Community",
      icon: box,
      description: repository.slice("https://".length),
      usage: "",
      installed: false,
      repository,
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
      item.keywords,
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
            Number(!!b.view?.candidate) - Number(!!a.view?.candidate) || alpha
          );
      }
    });
  return [...grouped].sort(([a], [b]) => a.localeCompare(b));
}
