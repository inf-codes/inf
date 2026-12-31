import type { LanStatus } from "@inf.codes/plugin-sdk/server";
import type { Client, Network } from "@inf.codes/ui-runtime";
import { statusForDisplay } from "./network";

export const pluginId = "inf.local-network";
export type Report =
  | { access: "create" | "member"; status?: never }
  | { access: "owner" | "viewer"; status: LanStatus };

export async function readSettings(
  { local, query }: Pick<Client, "local" | "query">,
  selected: string | null,
): Promise<Report> {
  // A phone or a remote selection inspects the selected computer. Its local
  // network.list describes a different device and cannot grant write access.
  let access: "owner" | "viewer" = "viewer";
  if (selected === null) {
    const network = await local<Network>("network.list", {});
    if (!network.mobile) {
      if (!network.configured) return { access: "create" };
      if (!network.owner) return { access: "member" };
      access = "owner";
    }
  }
  const status = await query<LanStatus>("plugin.call", {
    plugin: pluginId,
    method: "status",
    params: {},
  });
  return { access, status: statusForDisplay(status) };
}
