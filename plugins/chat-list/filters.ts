import type { Sourced } from "@inf.codes/plugin-sdk";
import type { ChatRow } from "../chats/model";
import type { Project } from "../projects/model";

export type ProjectRow = Sourced<Project>;
export const unassigned = "unassigned";

export function projectKey({ nodeId, item }: ChatRow) {
  return item.projectId ? JSON.stringify([nodeId, item.projectId]) : unassigned;
}

export function projectChoices(projects: ProjectRow[], computer: string) {
  return projects
    .filter(({ nodeId }) => !computer || nodeId === computer)
    .sort(
      (a, b) =>
        a.item.name.localeCompare(b.item.name) ||
        a.nodeId.localeCompare(b.nodeId),
    );
}

export function searchChats(
  list: ChatRow[],
  query: string,
  computer = "",
  {
    archived = false,
    project = "",
    names,
    computerName,
  }: {
    archived?: boolean;
    project?: string;
    names?: ReadonlyMap<string, string>;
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
      !!names?.get(key)?.toLowerCase().includes(match)
    );
  });
}
