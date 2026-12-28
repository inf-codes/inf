import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import { chunkBytes, maxBytes, maxFiles } from "../chats/attachments";
import type { Draft } from "../chats/model";
import { editDraft } from "../chats/skills";
import { prepareFiles } from "./files";

export interface Trigger {
  kind: "file" | "skill";
  query: string;
  start: number;
  end: number;
}

export function triggerAt(
  text: string,
  caret: number | null,
): Trigger | undefined {
  if (caret === null || caret < 1 || caret > text.length) return;
  const token =
    /(?:^|[\s\uFFFC])(@[^\s@\uFFFC]*|\$(?:[\p{L}_][\p{L}\p{N}_.:-]*)?)$/u.exec(
      // Include the boundary just before the longest accepted token.
      text.slice(Math.max(0, caret - 258), caret),
    )?.[1];
  if (!token || token.length > 257) return;
  if (token === "$" && /[\d.,]/.test(text[caret] ?? "")) return;
  return {
    kind: token[0] === "@" ? "file" : "skill",
    query: token.slice(1),
    start: caret - token.length,
    end: caret,
  };
}

export function insertSkill(
  draft: Draft,
  token: Trigger,
  name: string,
  scope: string,
) {
  const marker = `$${name}`;
  const after = draft.text.slice(token.end);
  const suffix = after.startsWith(" ") ? after : ` ${after}`;
  const next = editDraft(
    draft,
    draft.text.slice(0, token.start) + marker + suffix,
  );
  next.status = "idle";
  next.skills = {
    scope,
    items: [
      ...(next.skills?.items.filter((item) => item.start !== token.start) ??
        []),
      { name, start: token.start },
    ].sort((a, b) => a.start - b.start),
  };
  return { next, caret: token.start + marker.length + 1 };
}

export type Destination = {
  nodeId: string;
  projectId?: string;
  chatId?: string;
  provider?: string;
};

function binding({ chatId, projectId }: Destination): Record<string, string> {
  if (chatId) return { chatId };
  if (projectId) return { projectId };
  return {};
}

export type Option = { value: string; label: string; description: string };
export type Catalog = {
  items: Option[];
  status?:
    | "limited"
    | "unsupportedSkills"
    | "noProject"
    | "noAgent"
    | "lookupFailed";
  limit?: number;
  localOnly?: boolean;
};

function filePath(path: Json) {
  if (
    typeof path !== "string" ||
    path.length > 1024 ||
    /[\\:\p{Cc}\uFFFC]/u.test(path) ||
    path.split("/").some((part) => !part || part.startsWith("."))
  )
    throw Error("fileRead");
  return path;
}

export async function lookup(
  dispatch: Dispatch,
  target: Destination,
  kind: Trigger["kind"],
  query: string,
): Promise<Catalog> {
  const payload = binding(target);
  if (kind === "file") {
    if (!target.projectId) return { items: [], status: "noProject" };
    const data = await dispatch(target.nodeId, {
      plugin: "projects",
      action: "search",
      payload: { ...payload, query },
    });
    if (!isObject(data) || !Array.isArray(data.paths) || data.paths.length > 50)
      throw Error();
    const items = data.paths.map((raw) => {
      const value = filePath(raw);
      const label = value.slice(value.lastIndexOf("/") + 1);
      return { value, label, description: value === label ? "./" : value };
    });
    return { items, status: data.truncated === true ? "limited" : undefined };
  }
  if (!target.provider) return { items: [], status: "noAgent" };
  const data = await dispatch(target.nodeId, {
    plugin: "providers",
    action: "skills",
    payload: { ...payload, id: target.provider },
  });
  if (!isObject(data)) throw Error();
  if (data.supported === false)
    return { items: [], status: "unsupportedSkills" };
  if (
    data.supported !== true ||
    !Array.isArray(data.skills) ||
    data.skills.length > 512
  )
    throw Error();
  const items = data.skills.map((row) => {
    if (
      !isObject(row) ||
      typeof row.name !== "string" ||
      !/^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,127}$/u.test(row.name) ||
      typeof row.description !== "string" ||
      row.description.length > 512
    )
      throw Error();
    return {
      value: row.name,
      label: `$${row.name}`,
      description: row.description,
    };
  });
  return {
    items,
    limit: data.multiple === true ? 16 : 1,
    localOnly: data.localOnly === true,
  };
}

export async function projectFile(
  dispatch: Dispatch,
  target: Destination,
  path: string,
  draft: Draft,
  signal: AbortSignal,
) {
  if (!target.projectId) throw Error("fileRead");
  const existing = draft.files ?? [];
  if (existing.length >= maxFiles) throw Error("fileLimit");
  const remaining =
    maxBytes - existing.reduce((sum, file) => sum + file.size, 0);
  const name = filePath(path).split("/").at(-1) ?? "";
  let version: string | undefined;
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let offset = 0;
  do {
    signal.throwIfAborted();
    const part = await dispatch(target.nodeId, {
      plugin: "projects",
      action: "file",
      payload: { ...binding(target), path, offset },
    });
    signal.throwIfAborted();
    if (
      !isObject(part) ||
      typeof part.size !== "number" ||
      !Number.isSafeInteger(part.size) ||
      part.size < 0 ||
      typeof part.version !== "string" ||
      !/^[a-f0-9]{64}$/.test(part.version) ||
      typeof part.data !== "string" ||
      part.data.length > (chunkBytes * 4) / 3
    )
      throw Error("fileRead");
    if (part.size > remaining) throw Error("fileLimit");
    version ??= part.version;
    bytes ??= new Uint8Array(part.size);
    if (part.size !== bytes.length || part.version !== version)
      throw Error("fileRead");
    const chunk = atob(part.data);
    if (chunk.length !== Math.min(chunkBytes, bytes.length - offset))
      throw Error("fileRead");
    for (let i = 0; i < chunk.length; i++)
      bytes[offset++] = chunk.charCodeAt(i);
  } while (offset < bytes.length);
  const [file] = await prepareFiles([new File([bytes], name)], existing);
  return [
    {
      ...file,
      project: { nodeId: target.nodeId, projectId: target.projectId, path },
    },
  ];
}
