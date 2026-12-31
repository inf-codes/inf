import type { Client, Selection, Snapshot } from "@inf.codes/ui-runtime";
import manifest from "../plugin.json";
import { sessions } from "../session";

export const state = {
  identity: { networkId: "one", nodeId: "host" },
  plugins: [manifest, { id: "inf.files", enabled: true }],
} as Snapshot;

export const workspace = {
  id: "work",
  projectId: "project",
  path: "/checkout",
};
export const selection = {
  workspace,
  chat: { id: "chat" },
} as Selection;

export function getReview(client: Client, workspaceId = "work") {
  const review = sessions()(
    state,
    {
      ...selection,
      workspace: { ...workspace, id: workspaceId },
    },
    client,
  );
  if (!review) throw Error("Missing Git review");
  return review;
}
