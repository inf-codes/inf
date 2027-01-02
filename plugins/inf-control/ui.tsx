import fork from "@iconify-icons/ph/git-fork";
import {
  type Chat,
  type ComposerActions,
  defineView,
  type Selection,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect } from "react";
import { useTarget } from "./overview";
import { Settings } from "./settings";
import { ChatTasks } from "./tasks";

const settings = "settings.pages/v1";

export default defineView((ui) => {
  // Only workbench slots receive the client's current chat selection.
  let navigate: Selection["openChat"] | undefined;
  const preferences = ui.pages.register({
    area: settings,
    id: "settings",
    render: function Preferences({ active }) {
      const { node } = useTarget();
      return active ? <Settings key={node} /> : null;
    },
  });
  ui.navigation.add(settings, {
    id: "settings",
    label: "Inf Control",
    page: preferences,
    icon: fork,
    order: 6,
  });
  ui.slots.add<Selection>(
    "workbench.tools/v1",
    function Navigation({ openChat }) {
      useLayoutEffect(() => {
        navigate = openChat;
        return () => {
          navigate = undefined;
        };
      }, [openChat]);
      return null;
    },
  );
  // Signed replacements must keep the original slot keys. Leave the old
  // page outside the workbench so even a previously open route is dropped.
  ui.pages.register({
    area: "inf-control.retired/v1",
    id: "graph",
    render: () => null,
  });
  ui.slots.add("workbench.header.actions/v1", () => null);
  ui.slots.add<{ chat?: Chat } & ComposerActions>(
    "chat.widgets/v1",
    ({ chat, renderAction, rightPanel }) =>
      chat ? (
        <ChatTasks
          key={chat.id}
          chat={chat}
          renderAction={renderAction}
          rightPanel={rightPanel}
          openChat={(id, peer) => navigate?.(id, peer)}
        />
      ) : null,
  );
});
