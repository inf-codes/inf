import { useTranslation } from "@inf.codes/i18n";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { LocalFile } from "../chats/attachments";
import { ComposerContext, DraftContext, draftKey } from "../chats/model";
import { exportNotes } from "./annotation-export";
import {
  annotatedDraft,
  annotationLimit,
  type Note,
  type Region,
  remainingBytes,
} from "./annotations";
import { previewActivity } from "./preview-activity";

type Editor = { index: number; note: Note };

export function useAnnotations(
  name: string,
  close: () => void,
  source?: LocalFile,
) {
  const { t } = useTranslation("provider-activity");
  const surface = useContext(DraftContext);
  useLayoutEffect(previewActivity.enter, []);
  const scope = useContext(ComposerContext);
  const [notes, setNotes] = useState<Note[]>([]);
  const [undo, setUndo] = useState<Note[][]>([]);
  const [selected, select] = useState(-1);
  const [editor, edit] = useState<Editor>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [appended, setAppended] = useState<string>();
  const exporting = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);

  const heading = t("annotations.heading", { name });
  const key = JSON.stringify([
    scope?.nodeId,
    scope?.projectId,
    surface && draftKey(surface.selected, scope?.session?.group),
  ]);
  const [origin] = useState(key);
  const limit =
    !surface ||
    !scope?.nodeId ||
    scope.locked ||
    surface.recording ||
    surface.annotationsBlocked ||
    key !== origin
      ? "annotations.unavailable"
      : annotationLimit(surface.draft, heading, notes);
  // Leaving and returning to the same draft during encoding must still
  // invalidate the original export, even if its contents have not changed.
  const live = useRef<object | null>(null);
  useLayoutEffect(() => {
    live.current = limit ? null : {};
    return () => {
      live.current = null;
    };
  }, [limit, key, surface?.draft]);

  // Wait for the controlled draft to contain our exact file. A concurrent
  // edit, send or navigation must never appear to be a successful export.
  useLayoutEffect(() => {
    if (!appended) return;
    if (surface?.draft.files?.some((file) => file.id === appended)) {
      close();
    } else {
      exporting.current = false;
      setSaving(false);
      setError("annotations.changed");
      setAppended(undefined);
    }
  }, [appended, surface, close]);

  function change(next: Note[]) {
    setUndo([...undo.slice(-49), notes]);
    setNotes(next);
    select(-1);
    setError(undefined);
  }
  function revert() {
    if (editor || saving || !undo.length) return;
    setNotes(undo[undo.length - 1]);
    setUndo(undo.slice(0, -1));
    select(-1);
    setError(undefined);
  }
  function begin(region: Region, index = notes.length) {
    if (editor || saving) return;
    edit({ index, note: { ...region, text: notes[index]?.text ?? "" } });
    select(index);
    setError(undefined);
  }
  function cancel() {
    select(-1);
    edit(undefined);
  }
  function save() {
    const text = editor?.note.text.trim();
    if (!editor || !text) return;
    const next = [...notes];
    next[editor.index] = { ...editor.note, text };
    change(next);
    edit(undefined);
  }

  async function finish(image: HTMLImageElement | null) {
    if (exporting.current) return;
    if (editor) return input.current?.focus();
    if (!notes.length) return close();
    if (!image || !surface || limit) return;
    exporting.current = true;
    setSaving(true);
    setError(undefined);
    const { draft, update } = surface;
    const token = live.current;
    try {
      const file = await exportNotes(image, name, notes, remainingBytes(draft));
      if (!token || live.current !== token) throw Error("annotations.changed");
      const next = annotatedDraft(draft, file, heading, notes, source);
      update((previous) => (previous === draft ? next : previous));
      setAppended(file.id);
    } catch (reason) {
      exporting.current = false;
      setSaving(false);
      const message = reason instanceof Error ? reason.message : "";
      setError(
        message === "fileLimit" || message === "annotations.full"
          ? "annotations.full"
          : message === "annotations.tooLong" ||
              message === "annotations.changed"
            ? message
            : "annotations.failed",
      );
    }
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
    canUndo: !!undo.length,
    finish,
    saving,
    limit,
    error,
  };
}

export type Annotations = ReturnType<typeof useAnnotations>;
