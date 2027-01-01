import { defineView, type Selection } from "@inf.codes/ui-runtime";

const owner = "example.overview";

export default defineView((ui) => {
  ui.slots.add<Selection>("workbench.header.trailing/v1", ({ rightPanel }) => {
    if (!rightPanel) return null;
    const active = rightPanel.active === owner;
    return (
      <button
        type="button"
        aria-pressed={active}
        onClick={() => rightPanel.show(active ? undefined : owner)}
      >
        Overview
      </button>
    );
  });
  ui.slots.add<Selection>("workbench.right/v1", ({ rightPanel, chat }) =>
    rightPanel?.active === owner ? (
      <aside>{chat?.title ?? "No chat"}</aside>
    ) : null,
  );
});
