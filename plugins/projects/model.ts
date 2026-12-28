import {
  collection,
  type Dispatch,
  isObject,
  type Json,
  type PluginContext,
} from "@inf.codes/plugin-sdk";

export type Project = { id: string; name: string; worktreeOf?: string };

export function readProject(value: Json): Project | undefined {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    typeof value.name !== "string" ||
    !value.name.trim()
  )
    return;
  return {
    id: value.id,
    name: value.name,
    ...(typeof value.worktreeOf === "string" && value.worktreeOf
      ? { worktreeOf: value.worktreeOf }
      : {}),
  };
}

export function projects(context: PluginContext) {
  return collection(context, "projects", (value) =>
    Array.isArray(value)
      ? value.flatMap((item) => readProject(item) ?? [])
      : [],
  );
}

// Paths stay in the open picker or settings page on this device.
// The public snapshot contains names and local project IDs only.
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
  | "offline"
  | "changed"
  | "unknown";

function validName(label: string) {
  return Array.from(label).length <= 120 && !/[/\\\p{Cc}]/u.test(label);
}

function failure(reason: unknown): ProjectFailure {
  switch (reason) {
    case "outcome_unknown":
      return "unknown";
    case "offline":
      return "offline";
    case "unavailable":
      return "unavailable";
    case "forbidden":
      return "denied";
    default:
      return "failed";
  }
}

export async function createProject(
  dispatch: Dispatch,
  nodeId: string,
  path: string,
  name: string,
): Promise<{ project: Project } | { error: ProjectFailure }> {
  if (!nodeId) return { error: "unavailable" };
  if (!absolute(path)) return { error: "invalidPath" };
  const label = name.trim();
  if (!validName(label)) return { error: "invalidName" };
  try {
    const result = await dispatch(nodeId, {
      plugin: "projects",
      action: "create",
      payload: { path, ...(label && { name: label }) },
    });
    const project = readProject(result);
    return project ? { project } : { error: "unknown" };
  } catch (reason) {
    return {
      error: reason === "invalid_payload" ? "invalidFolder" : failure(reason),
    };
  }
}

export async function changeProject(
  dispatch: Dispatch,
  nodeId: string,
  id: string,
  change: { action: "rename"; name: string } | { action: "delete" },
): Promise<ProjectFailure | undefined> {
  if (!nodeId || !id) return "unavailable";
  try {
    if (change.action === "delete") {
      const result = await dispatch(nodeId, {
        plugin: "projects",
        action: "delete",
        payload: { id },
      });
      return result === true ? undefined : "unknown";
    }
    const name = change.name.trim();
    if (!name || !validName(name)) return "invalidName";
    const project = readProject(
      await dispatch(nodeId, {
        plugin: "projects",
        action: "rename",
        payload: { id, name },
      }),
    );
    return project?.id === id && project.name === name ? undefined : "unknown";
  } catch (reason) {
    return reason === "unavailable" ? "changed" : failure(reason);
  }
}
