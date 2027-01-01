import { defineView, useArea, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

const id = "example.notes";
const pages = "workbench.pages/v1";
const settings = "settings.pages/v1";
type Note = { id: number; body: string };

function Notes() {
  const { plugin } = useCore();
  const [notes, setNotes] = useState<Note[]>([]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    plugin<Note[]>(id, "list", {})
      .then(setNotes)
      .catch(() => setError("Could not load notes."))
      .finally(() => setBusy(false));
  }, [plugin]);

  async function save() {
    if (busy || !body.trim()) return;
    setBusy(true);
    setError("");
    try {
      setNotes(await plugin<Note[]>(id, "add", { body }));
      setBody("");
    } catch {
      setError("Could not save your note. Your draft is still here.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Quick notes</h1>
      <div className="editor">
        <textarea
          aria-label="New note"
          placeholder="Write a note…"
          rows={4}
          maxLength={2000}
          value={body}
          disabled={busy}
          onChange={(event) => setBody(event.target.value)}
        />
        <footer>
          <small>{body.length} / 2000</small>
          <button type="button" disabled={busy || !body.trim()} onClick={save}>
            Save note
          </button>
        </footer>
      </div>
      {error && <p role="alert">{error}</p>}
      <h2>Recent notes</h2>
      {!busy && !notes.length && !error && <p>Saved notes will appear here.</p>}
      {notes.map((note) => (
        <article key={note.id}>{note.body}</article>
      ))}
    </main>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({ area: pages, id: "list", render: Notes });
  ui.slots.add("workbench.tools/v1", function Launcher() {
    const screens = useArea(pages);
    return (
      <button
        type="button"
        aria-label="Quick notes"
        aria-pressed={screens.activeId === page}
        onClick={() => screens.open(page)}
      >
        Quick notes
      </button>
    );
  });

  const preferences = ui.pages.register({
    area: settings,
    id: "preferences",
    render: function Preferences() {
      const screens = useArea(pages);
      return (
        <section>
          <p>
            Notes are stored in this plugin’s private database on the selected
            computer.
          </p>
          <button type="button" onClick={() => screens.open(page)}>
            Open notes
          </button>
        </section>
      );
    },
  });
  ui.navigation.add(settings, {
    id: "notes",
    page: preferences,
    label: "Quick notes",
    order: 60,
  });
});
