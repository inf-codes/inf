import { inlineFile, type LocalFile } from "../chats/attachments";
import type { Draft } from "../chats/model";
import { editDraft } from "../chats/skills";

type Selection = { start: number; end: number };

export function insertFiles(
  draft: Draft,
  selection: Selection,
  incoming: LocalFile[],
): Draft {
  const { text, files = [] } = draft;
  const start = Math.min(Math.max(0, selection.start), text.length);
  const end = Math.min(Math.max(start, selection.end), text.length);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const count = (text: string) => text.split(inlineFile).length - 1;
  return {
    ...editDraft(draft, before + inlineFile.repeat(incoming.length) + after),
    status: "idle",
    files: [
      ...files.slice(0, count(before)),
      ...incoming,
      ...files.slice(files.length - count(after)),
    ],
  };
}

export function removeFile(draft: Draft, index: number): Draft {
  if (!draft.files?.[index]) return draft;
  let i = 0;
  const text = draft.text.replaceAll(inlineFile, () =>
    i++ === index ? "" : inlineFile,
  );
  return {
    ...editDraft(draft, text),
    status: "idle",
    files: draft.files.filter((_, i) => i !== index),
  };
}

export function editFiles(draft: Draft, text: string, ids: string[]): Draft {
  const available = new Map(draft.files?.map((file) => [file.id, file]));
  const files: LocalFile[] = [];
  let i = 0;
  const normalized = text.replaceAll(inlineFile, () => {
    const file = available.get(ids[i++]);
    if (!file) return "";
    files.push(file);
    available.delete(file.id);
    return inlineFile;
  });
  return { ...editDraft(draft, normalized), files, status: "idle" };
}
