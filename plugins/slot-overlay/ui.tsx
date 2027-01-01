import scan from "@iconify-icons/ph/scan";
import { Switch } from "@inf.codes/ui/components/switch";
import { defineView, useI18n, useSlotInspection } from "@inf.codes/ui-runtime";
import { useEffect } from "react";
import { Catalog } from "./catalog";
import {
  createInspector,
  type Inspector,
  shortcut,
  useInspector,
} from "./inspector";
import { Overlay } from "./overlay";

function Settings({ inspector }: { inspector: Inspector }) {
  const { t: tr } = useI18n("ui");
  const { active } = useInspector(inspector);
  return (
    <>
      <div className="ui-group">
        <label
          className="ui-row cursor-pointer"
          htmlFor="slot-inspector-enabled"
        >
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{tr("Highlight slots")}</span>
            <span className="ui-hint block">
              {tr("Toggle with")} <kbd>Cmd/Ctrl + Shift + L</kbd>
            </span>
          </span>
          <Switch
            id="slot-inspector-enabled"
            aria-label={tr("Highlight slots")}
            aria-keyshortcuts="Meta+Shift+L Control+Shift+L"
            checked={active}
            onCheckedChange={inspector.enable}
          />
        </label>
      </div>
      <section className="flex flex-col gap-3">
        <h3 className="ui-heading">{tr("Slot catalog")}</h3>
        <p className="ui-hint">
          {active
            ? tr(
                "Purple marks empty slots. Use the scan button to highlight one slot at a time.",
              )
            : tr(
                "Search registered and mounted slots. Turn on highlights to see which ones are on screen.",
              )}
        </p>
        <div className="ui-card flex h-[min(62dvh,38rem)] min-h-64 flex-col p-3 sm:p-4">
          <Catalog inspector={inspector} />
        </div>
      </section>
    </>
  );
}

const settings = "settings.pages/v1";

export default defineView((ui) => {
  const inspector = createInspector();
  const page = ui.pages.register({
    area: settings,
    id: "settings",
    render: ({ active }) =>
      active ? <Settings inspector={inspector} /> : null,
  });
  ui.navigation.add(settings, {
    id: "settings",
    page,
    label: "Slot Inspector",
    icon: scan,
    order: 90,
  });
  ui.slots.add("workbench.overlay/v1", function Inspection() {
    const { active } = useInspector(inspector);
    useSlotInspection(active);
    useEffect(() => {
      function key(event: KeyboardEvent) {
        if (!shortcut(event)) return;
        event.preventDefault();
        inspector.enable(!inspector.snapshot().active);
      }
      window.addEventListener("keydown", key);
      return () => {
        window.removeEventListener("keydown", key);
        inspector.enable(false);
      };
    }, []);
    return active ? <Overlay inspector={inspector} /> : null;
  });
});
