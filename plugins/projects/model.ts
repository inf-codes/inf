import {
  collection,
  type Dispatch,
  isObject,
  type Json,
  type PluginContext,
} from "@inf.codes/plugin-sdk";

export type Project = { id: string; name: string };

export function readProject(value: Json): Project | undefined {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    typeof value.name !== "string" ||
    !value.name.trim()
  )
    return;
  return { id: value.id, name: value.name };
}

export function projects(context: PluginContext) {
  return collection(context, "projects", (value) =>
    Array.isArray(value)
      ? value.flatMap((item) => readProject(item) ?? [])
      : [],
  );
}

// Paths belong only to the open menu on this device. The public snapshot
// contains the name and ID, even after creating a project.
export interface ProjectFolder extends Project {
  path: string;
}

function absolute(path: string) {
  return (
    /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(path) &&
    !/\p{Cc}/u.test(path) &&
    new TextEncoder().encode(path).length <= 4096
  );
}

export function readFolders(value: Json): ProjectFolder[] | undefined {
  if (!Array.isArray(value)) return;
  const folders = new Map<string, ProjectFolder>();
  for (const raw of value) {
    const project = readProject(raw);
    if (
      !project ||
      !isObject(raw) ||
      typeof raw.path !== "string" ||
      !absolute(raw.path) ||
      folders.has(project.id)
    )
      return;
    folders.set(project.id, { ...project, path: raw.path });
  }
  return [...folders.values()];
}

export type ProjectFailure =
  | "invalidPath"
  | "invalidName"
  | "invalidFolder"
  | "unavailable"
  | "denied"
  | "failed"
  | "unknown";

export async function createProject(
  dispatch: Dispatch,
  nodeId: string,
  path: string,
  name: string,
): Promise<{ project: Project } | { error: ProjectFailure }> {
  if (!nodeId) return { error: "unavailable" };
  if (!absolute(path)) return { error: "invalidPath" };
  const label = name.trim();
  if (Array.from(label).length > 120 || /[/\\\p{Cc}]/u.test(label))
    return { error: "invalidName" };
  try {
    const result = await dispatch(nodeId, {
      plugin: "projects",
      action: "create",
      payload: { path, ...(label && { name: label }) },
    });
    const project = readProject(result);
    return project ? { project } : { error: "unknown" };
  } catch (reason) {
    switch (reason) {
      case "outcome_unknown":
        return { error: "unknown" };
      case "invalid_payload":
        return { error: "invalidFolder" };
      case "unavailable":
        return { error: "unavailable" };
      case "forbidden":
        return { error: "denied" };
      default:
        return { error: "failed" };
    }
  }
}
