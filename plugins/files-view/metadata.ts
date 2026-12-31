import type { useCore } from "@inf.codes/ui-runtime";

type Core = Pick<
  ReturnType<typeof useCore>,
  "metadata" | "query" | "state" | "error"
>;
type Entry = { name: string; path: string; kind: "file" | "directory" };

// Only directory entries and the branch label are shared across chats. File
// contents, revisions and unsaved changes belong to the editor.
export function fileMetadata(
  { metadata, query, state, error }: Core,
  workspaceId?: string,
  directory = "",
) {
  if (
    error ||
    !state ||
    !workspaceId ||
    !state.workspaces.some((item) => item.id === workspaceId)
  )
    return;
  const plugin = state.plugins.find((item) => item.id === "inf.files");
  if (!plugin || plugin.enabled === false) return;
  const { identity } = state;
  const read = <T>(method: "list" | "branch", path = "") => {
    const key = metadata.key(
      identity,
      plugin,
      JSON.stringify([method, workspaceId, path]),
    );
    return {
      key,
      peek: () => metadata.peek<T>(key),
      load: (refresh = false) =>
        metadata.load(
          key,
          () =>
            query<T>("plugin.call", {
              plugin: "inf.files",
              method,
              params: path ? { workspaceId, path } : { workspaceId },
            }),
          refresh,
        ),
    };
  };
  return {
    list: read<Entry[]>("list", directory),
    branch: read<{ branch: string | null }>("branch"),
  };
}
