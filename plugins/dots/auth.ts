// The optional Dots login has its own credential. Never import another
// program's session, browser data or local CLI configuration.
import type { OAuthAuth, OAuthCredential } from "@earendil-works/pi-ai";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { type Account, validAccess } from "./account";
import { identifier, record, type SignInPrompt } from "./protocol";

export const chatGPTBase = "https://chatgpt.com/backend-api/";
const devicePage = "https://auth.openai.com/codex/device";
const timeout = 14 * 60_000;

export type Login = {
  oauth: Pick<OAuthAuth, "login" | "refresh">;
  open: (url: string) => boolean;
};

export function loginProvider(): Login {
  registerBunOAuthFlows();
  const oauth = openaiCodexProvider().auth.oauth;
  if (!oauth) throw Error();
  return {
    oauth,
    open(url) {
      const command =
        process.platform === "win32"
          ? [
              `${process.env.SYSTEMROOT}\\System32\\rundll32.exe`,
              "url.dll,FileProtocolHandler",
              url,
            ]
          : [
              process.platform === "darwin"
                ? "/usr/bin/open"
                : "/usr/bin/xdg-open",
              url,
            ];
      try {
        return Bun.spawnSync(command, {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          timeout: 5000,
        }).success;
      } catch {
        return false;
      }
    },
  };
}

function credential(value: unknown): OAuthCredential {
  if (
    !record(value) ||
    value.type !== "oauth" ||
    typeof value.access !== "string" ||
    !validAccess(value.access) ||
    typeof value.refresh !== "string" ||
    !validAccess(value.refresh) ||
    !Number.isSafeInteger(value.expires) ||
    typeof value.expires !== "number" ||
    !identifier(value.accountId)
  )
    throw Error();
  return {
    type: "oauth",
    access: value.access,
    refresh: value.refresh,
    expires: value.expires,
    accountId: value.accountId,
  };
}

// Use claims only for routing. The service must still authorize this exact
// personal account and verify both participants before any room operation.
function identity(token: OAuthCredential): Account {
  const data = JSON.parse(
    Buffer.from(token.access.split(".")[1], "base64url").toString("utf8"),
  );
  const claims = data["https://api.openai.com/auth"];
  const user = claims.chatgpt_user_id ?? claims.user_id;
  if (
    !identifier(user) ||
    !identifier(token.accountId) ||
    claims.chatgpt_account_id !== token.accountId ||
    (claims.chatgpt_account_is_fedramp !== undefined &&
      claims.chatgpt_account_is_fedramp !== false)
  )
    throw Error();
  return {
    base: chatGPTBase,
    account: token.accountId,
    user,
    access: token.access,
  };
}

export async function session(
  saved: unknown,
  login: () => Login = loginProvider,
) {
  const previous = credential(saved);
  const old = identity(previous);
  if (previous.expires > Date.now() + 120_000)
    return { account: old, privateValues: [previous.refresh] };
  const next = credential(
    await login().oauth.refresh(previous, AbortSignal.timeout(8500)),
  );
  const account = identity(next);
  if (
    account.user !== old.user ||
    account.account !== old.account ||
    next.expires <= Date.now()
  )
    throw Error();
  return {
    account,
    replacement: JSON.stringify(next),
    privateValues: [previous.access, previous.refresh, next.refresh],
  };
}

export async function authorize(
  device: boolean,
  prompt: (data: SignInPrompt) => void,
  { oauth, open }: Login = loginProvider(),
) {
  const signal = AbortSignal.timeout(timeout);
  let prompted = false;
  const token = credential(
    await oauth.login(
      {
        signal,
        async prompt(input) {
          const choice = device ? "device_code" : "browser";
          if (
            input.type === "select" &&
            input.options.some((option) => option.id === choice)
          )
            return choice;
          // The library offers pasted callback URLs as an alternative. Inf only
          // accepts its state-checked loopback callback or device authorization.
          if (!device && input.type === "manual_code") {
            const stop = input.signal
              ? AbortSignal.any([signal, input.signal])
              : signal;
            stop.throwIfAborted();
            return new Promise<string>((_, reject) =>
              stop.addEventListener("abort", () => reject(Error()), {
                once: true,
              }),
            );
          }
          throw Error();
        },
        notify(event) {
          signal.throwIfAborted();
          if (prompted) throw Error();
          const expiresAt = Date.now() + timeout;
          if (!device && event.type === "auth_url") {
            const url = new URL(event.url);
            if (
              url.origin !== "https://auth.openai.com" ||
              url.username ||
              url.password ||
              url.hash ||
              [
                "redirect_uri",
                "code_challenge",
                "code_challenge_method",
                "state",
              ].some((name) => url.searchParams.getAll(name).length !== 1) ||
              url.pathname !== "/oauth/authorize" ||
              url.searchParams.get("redirect_uri") !==
                "http://localhost:1455/auth/callback" ||
              url.searchParams.get("code_challenge_method") !== "S256" ||
              !url.searchParams.get("code_challenge") ||
              !url.searchParams.get("state") ||
              !open(url.href)
            )
              throw Error();
            prompt({ mode: "browser", expiresAt });
          } else if (
            device &&
            event.type === "device_code" &&
            event.verificationUri === devicePage &&
            /^[A-Z0-9-]{4,24}$/.test(event.userCode)
          ) {
            open(devicePage);
            prompt({ mode: "device", code: event.userCode, expiresAt });
          } else throw Error();
          prompted = true;
        },
      },
      { agentName: "inf-dots" },
    ),
  );
  signal.throwIfAborted();
  if (!prompted || token.expires <= Date.now()) throw Error();
  return {
    account: identity(token),
    replacement: JSON.stringify(token),
    refresh: token.refresh,
  };
}
