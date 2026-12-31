import type { Project, useCore, Workspace } from "@inf.codes/ui-runtime";

type Dispatch = ReturnType<typeof useCore>["plugin"];
function absolute(path: string) {
  return (
    /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(path) &&
    !/\p{Cc}/u.test(path) &&
    new TextEncoder().encode(path).length <= 4096
  );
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

// Register the repository and its checkout without writing an empty chat.
// Both operations return the existing entity on a repeated selection.
export async function createProject(
  dispatch: Dispatch,
  nodeId: string,
  path: string,
  name: string,
): Promise<{ project: Workspace } | { error: ProjectFailure }> {
  if (!nodeId) return { error: "unavailable" };
  if (!absolute(path)) return { error: "invalidPath" };
  const label = name.trim();
  if (!validName(label)) return { error: "invalidName" };
  try {
    const project = await dispatch<Project>("inf.projects", "create", {
      path,
      ...(label && { name: label }),
    });
    const workspace = await dispatch<Workspace>("inf.projects", "attach", {
      projectId: project.id,
      path,
    });
    return { project: workspace };
  } catch (reason) {
    const code =
      reason && typeof reason === "object" && "code" in reason
        ? reason.code
        : reason;
    switch (code) {
      case "outcome_unknown":
        return { error: "unknown" };
      case "permission_denied":
        return { error: "denied" };
      case "peer_offline":
        return { error: "offline" };
      case "invalid_repository":
      case "invalid_params":
      case "not_found":
      case "io_error":
        return { error: "invalidFolder" };
      default:
        return { error: "failed" };
    }
  }
}
