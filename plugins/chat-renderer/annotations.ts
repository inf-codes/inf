import {
  inlineFile,
  type LocalFile,
  maxBytes,
  maxFiles,
  messageText,
} from "../chats/attachments";
import type { Draft } from "../chats/model";

export type Point = { x: number; y: number };
export type Region = Point & { width: number; height: number };
export type Note = Region & { text: string };
export type Size = Pick<Region, "width" | "height">;

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

// Always measure the rendered image, including scroll offsets and EXIF rotation.
export function relativePoint({ x, y }: Point, rect: Region): Point {
  return {
    x: clamp((x - rect.x) / rect.width, 0, 1),
    y: clamp((y - rect.y) / rect.height, 0, 1),
  };
}

export function region(a: Point, b: Point, size: Size): Region {
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  if (width * size.width < 5 || height * size.height < 5)
    return { ...a, width: 0, height: 0 };
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width, height };
}

export function badge(mark: Region, { width, height }: Size, radius: number) {
  return {
    x: clamp(mark.x * width, radius, width - radius),
    y: clamp(mark.y * height, radius, height - radius),
  };
}

export function hitTest(notes: Note[], point: Point, size: Size) {
  const x = point.x * size.width;
  const y = point.y * size.height;
  let box = -1;
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    const center = badge(note, size, 12);
    if (Math.hypot(center.x - x, center.y - y) <= 14) return i;
    if (
      box < 0 &&
      point.x >= note.x &&
      point.x <= note.x + note.width &&
      point.y >= note.y &&
      point.y <= note.y + note.height
    )
      box = i;
  }
  return box;
}

export function remainingBytes(draft: Draft) {
  return (
    maxBytes - (draft.files ?? []).reduce((total, file) => total + file.size, 0)
  );
}

// Keep the chip separate from the editable list. Neither filenames nor pasted
// note text may introduce an extra inline attachment token.
function withNotes(draft: Draft, heading: string, lines: string[]) {
  const list = [heading, ...lines.map((text, i) => `${i + 1}. ${text}`)]
    .join("\n")
    .replaceAll(inlineFile, "");
  const separator = draft.text && !draft.text.endsWith("\n") ? "\n" : "";
  return `${draft.text}${separator}${inlineFile}\n\n${list}`;
}

export function annotationLimit(draft: Draft, heading: string, notes: Note[]) {
  if (!["idle", "failed", "uploadFailed"].includes(draft.status))
    return "annotations.unavailable";
  if ((draft.files?.length ?? 0) >= maxFiles || remainingBytes(draft) <= 0)
    return "annotations.full";

  // Count the expanded wire labels even if the existing draft has only
  // chips. Check room for at least one non-empty note before entering.
  const text = withNotes(
    draft,
    heading,
    notes.length ? notes.map((note) => note.text) : ["x"],
  );
  const wire = messageText({
    text,
    files: [...(draft.files ?? []), { mimeType: "image/png" }],
  });
  if (Array.from(wire).length > 4096)
    return notes.length ? "annotations.tooLong" : "annotations.noRoom";
}

export function annotatedDraft(
  draft: Draft,
  copy: LocalFile,
  heading: string,
  notes: Note[],
  source?: LocalFile,
): Draft {
  const limit = annotationLimit(draft, heading, notes);
  if (limit) throw Error(limit);
  if (!notes.length || copy.size > remainingBytes(draft))
    throw Error("annotations.full");
  if (source && !draft.files?.includes(source))
    throw Error("annotations.changed");
  // The copy must stay scoped even when the user removes the original.
  // Never send the source directory in the filename or editable notes.
  const project = source?.project;
  const file = project
    ? {
        ...copy,
        project: { nodeId: project.nodeId, projectId: project.projectId },
      }
    : copy;
  return {
    ...draft,
    status: "idle",
    files: [...(draft.files ?? []), file],
    text: withNotes(
      draft,
      heading,
      notes.map((note) => note.text),
    ),
  };
}
