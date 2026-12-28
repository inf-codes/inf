import { inlineFile, messageText } from "./attachments";
import type { Draft } from "./model";

export type SkillMention = { name: string; start: number };
export type DraftSkills = { scope: string; items: SkillMention[] };

export function skillScope(node: string, project?: string, provider?: string) {
  return JSON.stringify([node, project, provider]);
}

// Both editors report UTF-16 offsets. Keep explicit choices only while their
// marker is intact. Typing or pasting ordinary dollar text never creates one.
export function editDraft(draft: Draft, text: string): Draft {
  const next = { ...draft, text };
  if (!draft.skills || draft.text === text) return next;
  const before = draft.text;
  let left = 0;
  while (left < before.length && before[left] === text[left]) left++;
  const delta = text.length - before.length;
  let right = before.length;
  while (
    right > left &&
    right + delta > left &&
    before[right - 1] === text[right + delta - 1]
  )
    right--;
  const items = draft.skills.items.flatMap(({ start, name }) => {
    if (start >= right) start += delta;
    else if (start + name.length + 1 > left) return [];
    if (
      (start && !/[\s\uFFFC]/u.test(text[start - 1])) ||
      /[\p{L}\p{N}_.:-]/u.test(text[start + name.length + 1] ?? "")
    )
      return [];
    return [{ name, start }];
  });
  if (items.length) next.skills = { ...draft.skills, items };
  else delete next.skills;
  return next;
}

// A file occupies one unit in the editor and e.g. "[File #1]" on the wire.
export function submittedSkills(draft: Draft) {
  return draft.skills?.items.map(({ name, start }) => {
    const prefix = draft.text.slice(0, start);
    if (!prefix.includes(inlineFile)) return { name, start };
    const expanded = messageText({ ...draft, text: `${prefix}$` });
    return { name, start: expanded.length - 1 };
  });
}
