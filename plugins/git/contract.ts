import type { GitChange, GitDiff } from "@inf.codes/plugin-sdk/server";

export type Target = { base?: string; commit?: string };
export type Change = GitChange & { saved?: string };
export type Status = { branch: string | null; files: Change[] };
export type History = {
  branches: string[];
  commits: { id: string; subject: string }[];
};
export type Patch = GitDiff & { revision: string };

export function targetKey({ base, commit }: Target) {
  if (commit) return `commit:${commit}`;
  if (base) return `base:${base}`;
  return "local";
}

export function targetFromKey(value: string): Target {
  if (value.startsWith("base:")) return { base: value.slice(5) };
  if (value.startsWith("commit:")) return { commit: value.slice(7) };
  return {};
}
