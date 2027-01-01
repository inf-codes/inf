import { defineView, useArea, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

const id = "example.scratchpad";
const area = "workbench.pages/v1";
type Note = { value: string; revision: number };

function Scratchpad() {
  const { plugin } = useCore();
  const [note, setNote] = useState<Note>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    plugin<Note>(id, "load", {}).then(
      (result) => {
        if (!active) return;
        setNote(result);
        setDraft(result.value);
      },
      () => {
        if (active) setError("Could not load. Reopen Scratchpad to retry.");
      },
    );
    return () => {
      active = false;
    };
  }, [plugin]);

  async function save() {
    if (!note || busy || !draft.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await plugin<Note>(id, "save", {
        body: draft,
        revision: note.revision,
      });
      setNote(result);
      setDraft(result.value);
    } catch {
      setError(
        "Copy your draft, then reopen Scratchpad to check the latest note.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Scratchpad</h1>
      <textarea
        aria-label="Note"
        rows={6}
        maxLength={2000}
        value={draft}
        disabled={!note || busy}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button
        type="button"
        disabled={!note || busy || !draft.trim() || draft.trim() === note.value}
        onClick={save}
      >
        {busy ? "Saving…" : "Save"}
      </button>
      {error && <p role="alert">{error}</p>}
      <p aria-live="polite">{note && `Revision ${note.revision}`}</p>
    </main>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({ id: "note", area, render: Scratchpad });
  ui.slots.add("workbench.tools/v1", function Launcher() {
    const pages = useArea(area);
    return (
      <button
        type="button"
        aria-pressed={pages.activeId === page}
        onClick={() => pages.open(page)}
      >
        Scratchpad
      </button>
    );
  });
});
