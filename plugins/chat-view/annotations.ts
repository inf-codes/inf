import { useRef, useState } from "react";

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

type Editor = { index: number; note: Note };

export function useAnnotations() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [past, setPast] = useState<Note[][]>([]);
  const [editor, edit] = useState<Editor>();
  const [selected, select] = useState(-1);
  const input = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState("");

  function cancel() {
    edit(undefined);
    select(-1);
    setError("");
  }
  function change(next: Note[]) {
    setPast([...past.slice(-30), notes]);
    setNotes(next);
    cancel();
  }
  function revert() {
    const previous = past.at(-1);
    if (!previous || editor) return;
    setNotes(previous);
    setPast(past.slice(0, -1));
    cancel();
  }
  function begin(mark: Region, index = notes.length) {
    if (editor || index >= 50) return;
    edit({ index, note: { ...mark, text: notes[index]?.text ?? "" } });
    select(index);
    setError("");
  }
  function save() {
    if (!editor?.note.text.trim()) return;
    const next = [...notes];
    next[editor.index] = { ...editor.note, text: editor.note.text.trim() };
    change(next);
  }
  const visible = [...notes];
  if (editor) visible[editor.index] = editor.note;
  return {
    notes,
    visible,
    selected,
    select,
    editor,
    edit,
    input,
    begin,
    cancel,
    save,
    change,
    revert,
    canUndo: !!past.length,
    error,
    setError,
  };
}

export type Annotations = ReturnType<typeof useAnnotations>;
