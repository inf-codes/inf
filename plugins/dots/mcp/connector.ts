// Based on bb's experimental connector handoff (../../BB-LICENSE.md).
import { record, ticket } from "../protocol";
import { authorize, origin, resource, scope, token } from "./protocol";

const name = "Inf";
const description = `Control Inf at ${resource}`;
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(id);
type Request = (path: string, body?: object) => Promise<unknown>;

export async function connectChatGPT(
  request: Request,
  open: (url: string) => boolean,
  pairing: string,
) {
  const manual = { step: "manual" };
  if (!ticket(pairing)) return manual;
  try {
    const list = await request("ps/plugins/list?scope=USER&limit=200");
    if (
      !record(list) ||
      !Array.isArray(list.plugins) ||
      !record(list.pagination) ||
      list.pagination.next_page_token
    )
      return manual;
    const existing = list.plugins.filter(
      (p) =>
        record(p) &&
        p.scope === "USER" &&
        record(p.release) &&
        typeof p.release.display_name === "string" &&
        p.release.display_name.trim().toLowerCase() === "inf",
    );
    if (
      existing.length > 1 ||
      existing.some((p) => p.release.description !== description)
    )
      return manual;
    let id = existing[0]?.connector_id;
    if (!existing.length) {
      const discovered = await request("aip/connectors/mcp/oauth_config", {
        mcp_url: resource,
      });
      if (!record(discovered) || !record(discovered.oauth_config))
        return manual;
      const config = discovered.oauth_config;
      if (
        config.type !== "OAUTH" ||
        config.resource !== resource ||
        config.authorization_url !== authorize ||
        config.token_url !== token ||
        config.authorization_server_base !== origin ||
        config.pkce_required !== true ||
        !Array.isArray(config.pkce_methods) ||
        !config.pkce_methods.includes("S256") ||
        config.client_id_metadata_document_supported !== true ||
        !Array.isArray(config.scopes_supported) ||
        !config.scopes_supported.includes(scope)
      )
        return manual;
      const created = await request("aip/connectors/mcp", {
        name,
        description,
        mcp_url: resource,
        logo_url: null,
        auth_request: {
          supported_auth: [config],
          use_cimd: true,
          default_scopes: [scope],
        },
      });
      if (!record(created) || !record(created.connector)) return manual;
      id = created.connector.id;
    }
    if (!validId(id)) return manual;
    // ChatGPT's web client needs its own pending callback state. Let the
    // browser start OAuth after pairing, even when reusing an existing app.
    // The fragment never enters HTTP logs, ChatGPT, or the plugin response.
    return open(`${authorize}?browser=1#${pairing}`)
      ? { step: "approve" }
      : manual;
  } catch {
    return manual;
  }
}
