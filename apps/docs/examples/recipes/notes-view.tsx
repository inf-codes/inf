import { defineView, useArea, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

const id = "example.notes";
const area = "workbench.pages/v1";
type Note = { id: number; body: string };

function Notes() {
  const { plugin } = useCore();
  const [notes, setNotes] = useState<Note[]>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    plugin<Note[]>(id, "recent", {}).then(
      (rows) => {
        if (active) setNotes(rows);
      },
      () => {
        if (active) setError("Reopen Notes to retry.");
      },
    );
    return () => {
      active = false;
    };
  }, [plugin]);

  async function add() {
    if (!notes || busy || !draft.trim()) return;
    setBusy(true);
    setError("");
    try {
      const added = await plugin<Note>(id, "add", { body: draft.trim() });
      setNotes([added, ...notes].slice(0, 20));
      setDraft("");
    } catch {
      setError(
        "Copy the draft and reopen Notes to check whether it was added.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Notes</h1>
      <textarea
        aria-label="New note"
        maxLength={2000}
        disabled={!notes || busy}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button
        type="button"
        disabled={!notes || busy || !draft.trim()}
        onClick={add}
      >
        Add
      </button>
      {error && <p role="alert">{error}</p>}
      <ol>
        {notes?.map((row) => (
          <li key={row.id}>{row.body}</li>
        ))}
      </ol>
    </main>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({ area, id: "recent", render: Notes });
  ui.slots.add("workbench.tools/v1", function Launcher() {
    const pages = useArea(area);
    return (
      <button
        type="button"
        aria-pressed={pages.activeId === page}
        onClick={() => pages.open(page)}
      >
        Notes
      </button>
    );
  });
});
