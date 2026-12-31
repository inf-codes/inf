export type WorkspacePath = { workspaceId: string; path: string };
export type FileEntry = {
  name: string;
  path: string;
  kind: "file" | "directory";
};
export type FileContents = { path: string; content: string; revision: string };
export type FileEdit = WorkspacePath & {
  content: string;
  expectedRevision: string;
};
export type GitChange = { path: string; status: string };
export type GitDiff = { path: string; diff: string };

export function files(call: <T>(method: string, params: object) => Promise<T>) {
  return {
    files: {
      list: (input: { workspaceId: string; path?: string }) =>
        call<FileEntry[]>("files.list", input),
      read: (input: WorkspacePath) => call<FileContents>("files.read", input),
      write: (input: FileEdit) => call<FileContents>("files.write", input),
    },
    git: {
      branch: (input: { workspaceId: string }) =>
        call<{ branch: string | null }>("git.branch", input),
      status: (input: { workspaceId: string }) =>
        call<GitChange[]>("git.status", input),
      diff: (input: WorkspacePath) => call<GitDiff>("git.diff", input),
    },
  };
}
