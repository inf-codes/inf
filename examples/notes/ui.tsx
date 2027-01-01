import { defineView, useArea, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

const id = "example.notes";
const pages = "workbench.pages/v1";
const settings = "settings.pages/v1";
type Note = { id: number; body: string };

function Notes() {
  const { t } = useI18n();
  const { plugin } = useCore();
  const [notes, setNotes] = useState<Note[]>([]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    plugin<Note[]>(id, "list", {})
      .then(setNotes)
      .catch(() => setError("loadError"))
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
      setError("saveError");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>{t("navigation.notes")}</h1>
      <div className="editor">
        <textarea
          aria-label={t("newNote")}
          placeholder={t("placeholder")}
          rows={4}
          maxLength={2000}
          value={body}
          disabled={busy}
          onChange={(event) => setBody(event.target.value)}
        />
        <footer>
          <small>{body.length} / 2000</small>
          <button type="button" disabled={busy || !body.trim()} onClick={save}>
            {t("save")}
          </button>
        </footer>
      </div>
      {error && <p role="alert">{t(error)}</p>}
      <h2>{t("recent")}</h2>
      {!busy && !notes.length && !error && <p>{t("empty")}</p>}
      {notes.map((note) => (
        <article key={note.id}>{note.body}</article>
      ))}
    </main>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({ area: pages, id: "list", render: Notes });
  ui.slots.add("workbench.tools/v1", function Launcher() {
    const { t } = useI18n();
    const screens = useArea(pages);
    return (
      <button
        type="button"
        aria-label={t("navigation.notes")}
        aria-pressed={screens.activeId === page}
        onClick={() => screens.open(page)}
      >
        {t("navigation.notes")}
      </button>
    );
  });

  const preferences = ui.pages.register({
    area: settings,
    id: "preferences",
    render: function Preferences() {
      const { t } = useI18n();
      const screens = useArea(pages);
      return (
        <section>
          <p>{t("privacy")}</p>
          <button type="button" onClick={() => screens.open(page)}>
            {t("open")}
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
