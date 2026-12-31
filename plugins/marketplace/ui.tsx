import puzzle from "@iconify-icons/ph/puzzle-piece";
import close from "@iconify-icons/ph/x";
import {
  defineView,
  errorMessage,
  Icon,
  useCore,
  useViews,
} from "@inf.codes/ui-runtime";
import { useRef, useState } from "react";

function Packages() {
  const { state } = useCore();
  const views = useViews();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [entries, setEntries] = useState(() => views?.list() ?? []);
  if (!views) return null;
  const local = views;
  async function run(action: () => Promise<void> | void) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setEntries(local.list());
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="mp-open"
        type="button"
        onClick={() => {
          dialog.current?.showModal();
          void run(() => local.scan());
        }}
      >
        <Icon glyph={puzzle} size={18} /> Plugins
      </button>
      <dialog aria-label="Plugins" ref={dialog} className="mp-dialog">
        <header>
          <h2>Plugins</h2>
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => local.scan())}
          >
            Check for updates
          </button>
          <button
            type="button"
            className="wb-icon"
            aria-label="Close plugins"
            onClick={() => dialog.current?.close()}
          >
            <Icon glyph={close} />
          </button>
        </header>
        <div className="mp-list">
          <p>Trusted local packages. Updates include all listed permissions.</p>
          {(error || views.notice) && (
            <p role="alert">{error || views.notice}</p>
          )}
          <h3>Interface</h3>
          {entries.map(({ id, version, permissions, candidate, restore }) => (
            <section key={id}>
              <div>
                <strong>{id}</strong> <span>{version}</span>
                {restore && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run(restore)}
                  >
                    Roll back
                  </button>
                )}
                {candidate && (
                  <button
                    type="button"
                    className="wb-primary"
                    disabled={busy}
                    onClick={() => run(() => local.update(id))}
                  >
                    Update to {candidate.version}
                  </button>
                )}
              </div>
              <p>{permissions.join(" · ")}</p>
              {candidate &&
                candidate.permissions.join() !== permissions.join() && (
                  <p className="mp-change">
                    After update · {candidate.permissions.join(" · ")}
                  </p>
                )}
            </section>
          ))}
          <h3>Server</h3>
          {state?.plugins.map(({ id, version, permissions }) => (
            <section key={id}>
              <div>
                <strong>{id}</strong> <span>{version}</span>
              </div>
              <p>{permissions.join(" · ")}</p>
            </section>
          ))}
        </div>
      </dialog>
    </>
  );
}

export default defineView((ui) => ui.slots.add("workbench.tools/v1", Packages));
