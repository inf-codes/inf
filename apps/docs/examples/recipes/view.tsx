import { defineView, type Selection } from "@inf.codes/ui-runtime";

export default defineView((ui) => {
  ui.slots.add<Pick<Selection, "chat">>(
    "workbench.header.trailing/v1",
    ({ chat }) => (chat?.pinned ? <span>Pinned</span> : null),
  );
});
