import fork from "@iconify-icons/ph/git-fork";
import { Button } from "@inf.codes/ui/components/button";
import {
  type Chat,
  defineView,
  Icon,
  type Selection,
  useArea,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect } from "react";
import { GraphPage, type OpenChat, pages } from "./graph";
import { Delegate } from "./request";
import { useTarget } from "./session";
import { Settings } from "./settings";
import { ChatTasks } from "./tasks";

const settings = "settings.pages/v1";

export default defineView((ui) => {
  // Only workbench slots receive the client's current chat selection.
  let navigate: OpenChat | undefined;
  const openChat: OpenChat = (id) => navigate?.(id);
  const page = ui.pages.register({
    area: pages,
    id: "graph",
    validate: (params) =>
      Object.keys(params).every(
        (key) => key === "taskId" && typeof params.taskId === "string",
      ),
    render: (props) => <GraphPage {...props} openChat={openChat} />,
  });
  const preferences = ui.pages.register({
    area: settings,
    id: "settings",
    render: function Preferences({ active }) {
      const { node } = useTarget();
      return active ? <Settings key={node} page={page} /> : null;
    },
  });
  ui.navigation.add(settings, {
    id: "settings",
    label: "Inf Control",
    page: preferences,
    icon: fork,
    order: 6,
  });
  ui.slots.add<Selection>("workbench.tools/v1", function Launcher(selection) {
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
          variant="ghost"
          size="icon-lg"
          aria-pressed={screens.activeId === page}
          className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
          title="Agent Graph"
          aria-label="Agent Graph"
          type="button"
          onClick={() => screens.open(page)}
        >
          <Icon glyph={fork} size={20} />
        </Button>
      </span>
    );
  });
  ui.slots.add<Selection>("workbench.header.actions/v1", ({ chat }) =>
    chat ? <Delegate key={chat.id} chat={chat} /> : null,
  );
  ui.slots.add<{ chat?: Chat }>("chat.widgets/v1", ({ chat }) =>
    chat ? (
      <ChatTasks key={chat.id} chat={chat} openChat={openChat} page={page} />
    ) : null,
  );
});
