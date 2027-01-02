import bell from "@iconify-icons/ph/bell";
import {
  defineView,
  type Selection,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { clientSession } from "./client";
import { Overlay, useNode } from "./overlay";
import { ChatLevel, Settings } from "./settings";

const area = "settings.pages/v1";
export default defineView((ui) => {
  const session = clientSession();
  const page = ui.pages.register({
    area,
    id: "notifications",
    render: function Preferences({ active }) {
      const { t: tr } = useI18n("ui");
      const node = useNode();
      if (!active) return null;
      return node ? (
        <Settings key={node} node={node} session={session} />
      ) : (
        <p className="ui-empty">
          {tr("Connect to a computer with Push Notifications enabled.")}
        </p>
      );
    },
  });
  ui.navigation.add(area, {
    id: "notifications",
    label: "Push Notifications",
    icon: bell,
    page,
    order: 7,
  });
  ui.slots.add<Selection>("workbench.overlay/v1", (selection) => (
    <Overlay session={session} selection={selection} />
  ));
  ui.slots.add<Selection>(
    "workbench.header.actions/v1",
    function Bell({ chat, statusBar }) {
      const node = useNode();
      const { state } = useCore();
      if (!node || !chat || chat.archived) return null;
      const latest = state?.turns
        .filter((turn) => turn.chatId === chat.id)
        .at(-1);
      const control = (
        <ChatLevel
          key={`${node}:${chat.id}`}
          chatId={chat.id}
          session={session}
          delegated={
            !!latest?.initiator?.split("/").includes("inf.inf-control")
          }
        />
      );
      return statusBar ? statusBar.end(control) : control;
    },
  );
});
