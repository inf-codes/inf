# Slot Inspector

Slot Inspector (`inf.slot-overlay`) is an optional Inf V1 view for finding extension points. It runs in the current window without a server component, RPC permissions or saved preferences.

## Find a slot

Open **Settings → Slot Inspector**. Search by slot name or contributing plugin ID. Each copy button copies one exact value, including any version suffix. If the device blocks clipboard access, select the text and copy it manually.

**All** combines registered and mounted slots reported by the runtime, including third-party slots. **Unowned** shows slots with no registered contributors while highlights are off. An owner is a plugin that contributes a view to the slot. A registered view can return no content.

## Inspect the current screen

Turn on **Highlight slots** or press **Cmd + Shift + L** on macOS or **Ctrl + Shift + L** on other platforms. Navigate to the screen you want to inspect. The outlines and labels let clicks and touches through.

- Teal outlines show the combined bounds of the content between a slot's markers. Purple dashed markers show estimated insertion points for slots with no measurable content.
- Open the floating **Slot catalog** for the current screen. **Mounted** includes hidden pages. **Visible** counts instances in the viewport after clipping to scroll containers. **Empty** shows slots with at least one visible insertion point. Repeated slots share a catalog row and have separate highlights.
- Use the scan button next to a visible slot to isolate it. Choose **Show all** to restore the other labels. The arrow moves the toolbar to the opposite edge of the screen.
- Turn highlights off with the toolbar's close button, the settings switch or the keyboard shortcut. Inspection starts off and stops when the plugin is disabled or the window reloads.

Overlapping windows can obscure otherwise visible slots. A view rendered into a portal outside its marker pair is marked at its insertion point. The inspector never inserts measurement elements into the workspace.

## Runtime and tests

The view contributes to `settings.pages/v1` and `workbench.overlay/v1`. The permanently mounted overlay calls `useSlotInspection`. The catalog reads `useSlotCatalog` independently. Only active inspection observes the DOM and measures ranges between sibling `template[data-inf-slot-start]` and `template[data-inf-slot-end]` markers.

From the repository root, run `bun test ./plugins/slot-overlay/tests` and `bun run --cwd plugins/slot-overlay typecheck`. The isolated tests use the Inf view registry, server-rendered React markup and deterministic geometry fixtures.
