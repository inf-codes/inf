import type { Sourced } from "@inf.codes/plugin-sdk";
import type { ChatRow } from "../chats/model";
import type { DeviceDisplay } from "../devices/display";
import type { Project } from "../projects/model";

export type ProjectRow = Sourced<Project>;
export type ProjectChoice = ProjectRow & { label: string };
export const unassigned = "unassigned";
export const pinned = "pinned";

// Equal display names include the routing ID at the end of the label.
// In the narrow list show that ID before truncation hides the distinction.
export function shortComputer({ id, label, fullName }: DeviceDisplay) {
  return label === fullName ? id : label;
}

export function projectKey({ nodeId, item }: ChatRow) {
  return item.projectId ? JSON.stringify([nodeId, item.projectId]) : unassigned;
}

export function projectChoices(projects: ProjectRow[], computer: string) {
  const rows = projects
    .filter(({ nodeId }) => !computer || nodeId === computer)
    .sort(
      (a, b) =>
        a.item.name.localeCompare(b.item.name) ||
        a.nodeId.localeCompare(b.nodeId) ||
        a.item.id.localeCompare(b.item.id),
    );
  // Two manually registered folders on one computer can share a name.
  // Include a distinguishing part of the local ID only for those labels.
  return rows.map((row, index) => {
    const { item, nodeId } = row;
    const siblings = [rows[index - 1], rows[index + 1]].filter(
      (other) => other?.nodeId === nodeId && other.item.name === item.name,
    );
    let length = 6;
    while (
      length < item.id.length &&
      siblings.some(({ item: other }) =>
        other.id.startsWith(item.id.slice(0, length)),
      )
    )
      length++;
    const label = siblings.length
      ? `${item.name} · ${item.id.slice(0, length)}`
      : item.name;
    return { ...row, label };
  });
}

// Only an explicit link on the same owner changes the display group. A
// renamed copy loses that link. Filters and mutations always use the leaf.
export function projectIndex(choices: ProjectChoice[]) {
  const projects = new Map(choices.map((project) => [project.key, project]));
  const groups = new Map<string, ProjectChoice>();
  const names = new Map<string, string>();
  for (const project of choices) {
    const { item, key, nodeId } = project;
    const source = item.worktreeOf
      ? projects.get(JSON.stringify([nodeId, item.worktreeOf]))
      : undefined;
    groups.set(key, source ?? project);
    names.set(
      key,
      source ? `${project.label}\n${source.label}` : project.label,
    );
  }
  return { projects, groups, names };
}

export type ProjectIndex = ReturnType<typeof projectIndex>;

export function groupChats(list: ChatRow[], { groups }: ProjectIndex) {
  // chats() is already ordered by activity. The first unpinned row in a
  // project determines its position, independently of the global pins.
  const pins: ChatRow[] = [];
  const sections = new Map<string, ChatRow[]>();
  for (const row of list) {
    if (row.item.pinned) {
      pins.push(row);
      continue;
    }
    const key = groups.get(projectKey(row))?.key ?? unassigned;
    const rows = sections.get(key);
    if (rows) rows.push(row);
    else sections.set(key, [row]);
  }
  const entries = [...sections];
  if (pins.length) entries.unshift([pinned, pins]);
  return entries;
}

export function searchChats(
  list: ChatRow[],
  query: string,
  computer = "",
  {
    archived = false,
    project = "",
    names,
    branches,
    computerName,
  }: {
    archived?: boolean;
    project?: string;
    names?: ReadonlyMap<string, string>;
    branches?: ReadonlyMap<string, string>;
    computerName?: (id: string) => string;
  } = {},
) {
  const match = query.trim().toLowerCase();
  return list.filter((row) => {
    const { nodeId, item } = row;
    if (!!item.archived !== archived || (computer && computer !== nodeId))
      return false;
    const binding = projectKey(row);
    // A removed project can still supply the working folder of an old chat.
    const key = names && !names.has(binding) ? unassigned : binding;
    if (project && key !== project) return false;
    return (
      !match ||
      nodeId.toLowerCase().includes(match) ||
      !!computerName?.(nodeId).toLowerCase().includes(match) ||
      item.title.toLowerCase().includes(match) ||
      !!branches?.get(binding)?.toLowerCase().includes(match) ||
      !!names?.get(key)?.toLowerCase().includes(match)
    );
  });
}
