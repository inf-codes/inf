import { official } from "../index";

type SlotData = { infSlot: string; contributors?: string; builtin?: string };
export type Marker = HTMLTemplateElement & { dataset: SlotData };

export function markers() {
  return document.querySelectorAll<Marker>("template[data-inf-slot]");
}

// External manifests only admit lowercase IDs. Some otherwise valid slots
// accept only trusted builtins or route external content elsewhere.
const internal = new Set([
  "root",
  "chat-list.footer",
  "chats.settings",
  "chat-renderer.blocks",
  "chat-renderer.control",
  "chat-renderer.text",
  "workbench.right",
]);
const rightPanel = official.some(
  ({ manifest }) => manifest.slot === "workbench.right",
);

export function access(name: string, builtin = false) {
  if (name === "chats.runtime") return "service";
  if (builtin || internal.has(name) || /[A-Z]/.test(name)) return "internal";
  return "public";
}

export function inventory(
  slots: Record<string, string>,
  mounted: Iterable<{ dataset: SlotData }>,
  dynamic: string,
) {
  const rows = new Map(
    Object.entries(slots)
      .filter(
        ([name]) =>
          rightPanel ||
          (name !== "workbench.tools" && name !== "workbench.right"),
      )
      .map(([name, description]) => [
        name,
        {
          name,
          description,
          access: access(name),
          count: 0,
          contributors: new Set<string>(),
        },
      ]),
  );
  for (const { dataset } of mounted) {
    const name = dataset.infSlot;
    const row = rows.get(name) ?? {
      name,
      description: dynamic,
      access: access(name, dataset.builtin !== undefined),
      count: 0,
      contributors: new Set<string>(),
    };
    row.count++;
    if (dataset.builtin !== undefined) row.access = "internal";
    for (const id of dataset.contributors?.split(" ") ?? [])
      if (id) row.contributors.add(id);
    rows.set(name, row);
  }
  return [...rows.values()];
}
