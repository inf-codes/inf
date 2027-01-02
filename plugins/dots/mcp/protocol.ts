import { ticket } from "../protocol";

// Fixed endpoints. Never use a URL supplied by a chat, a tool or a service response.
export const origin = "https://relay.inf.codes";
export const health = `${origin}/dots/healthz`;
export const socket = "wss://relay.inf.codes/dots/link";
export const resource = `${origin}/dots/mcp`;
export const client = "https://chatgpt.com/oauth/client.json";
export const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
export const authorize = `${origin}/dots/oauth/authorize`;
export const token = `${origin}/dots/oauth/token`;
export const revoke = `${origin}/dots/oauth/revoke`;
export const scope = "inf";
export function authorization(url: URL) {
  const q = url.searchParams;
  const get = (key: string) => (q.getAll(key).length === 1 ? q.get(key) : null);
  const challenge = get("code_challenge");
  const state = get("state");
  if (
    url.origin + url.pathname !== authorize ||
    url.username ||
    url.password ||
    url.hash ||
    !ticket(challenge) ||
    !state ||
    state.length > 2048 ||
    get("response_type") !== "code" ||
    get("code_challenge_method") !== "S256" ||
    get("client_id") !== client ||
    (q.has("scope") && get("scope") !== scope) ||
    get("resource") !== resource ||
    get("redirect_uri") !== callback
  )
    return;
  return { challenge, state };
}
