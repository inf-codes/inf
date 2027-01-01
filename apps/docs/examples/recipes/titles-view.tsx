import { defineView, type Selection, useCore } from "@inf.codes/ui-runtime";
import { useState } from "react";

function Count({ workspaceId }: { workspaceId: string }) {
  const { plugin } = useCore();
  const [label, setLabel] = useState("Count chats");
  const [busy, setBusy] = useState(false);

  async function count() {
    setBusy(true);
    try {
      const titles = await plugin<string[]>("example.titles", "titles", {
        workspaceId,
      });
      setLabel(`Active chats: ${titles.length}`);
    } catch {
      setLabel("Retry count");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" disabled={busy} onClick={count}>
      {label}
    </button>
  );
}

export default defineView((ui) => {
  ui.slots.add<Pick<Selection, "workspace">>(
    "workbench.header.trailing/v1",
    ({ workspace }) =>
      workspace ? (
        <Count key={workspace.id} workspaceId={workspace.id} />
      ) : null,
  );
});
