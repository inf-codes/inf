import graph from "@iconify-icons/ph/graph";
import {
  type ControlActions,
  useTarget,
} from "@inf.codes/plugin-inf-control/overview";
import { Button } from "@inf.codes/ui/components/button";
import {
  defineView,
  Icon,
  type Selection,
  useArea,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect } from "react";
import { GraphLink, GraphPage, type OpenChat, pages } from "./graph";

export default defineView((ui) => {
  let navigate: OpenChat | undefined;
  const page = ui.pages.register({
    area: pages,
    id: "graph",
    validate: (params) =>
      Object.keys(params).every(
        (key) => key === "taskId" && typeof params.taskId === "string",
      ),
    render: (props) => (
      <GraphPage {...props} openChat={(id) => navigate?.(id)} />
    ),
  });
  ui.slots.add<ControlActions>("inf-control.actions/v1", (props) => (
    <GraphLink {...props} page={page} />
  ));
  ui.slots.add<Selection>("workbench.tools/v1", function Launcher(selection) {
    const { t: tr } = useI18n("ui");
    const screens = useArea(pages);
    const { enabled } = useTarget();
    useLayoutEffect(() => {
      navigate = (id) => {
        screens.clear();
        selection.openChat(id);
      };
      return () => {
        navigate = undefined;
      };
    }, [selection, screens]);
    if (!enabled) return null;
    return (
      <span className="graph-launcher contents">
        <Button
          // Keep the position and visibility saved before the split.
          data-rail-key="inf.inf-control"
          variant="ghost"
          size="icon-lg"
          aria-pressed={screens.activeId === page}
          className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
          title={tr("Agent Graph")}
          aria-label={tr("Agent Graph")}
          type="button"
          onClick={() => screens.open(page)}
        >
          <Icon glyph={graph} size={20} />
        </Button>
      </span>
    );
  });
});
