import type { Login } from "../auth";
export const authorizeUrl =
  "https://auth.openai.com/oauth/authorize?code_challenge_method=S256&code_challenge=test&state=test&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";
export const devicePage = "https://auth.openai.com/codex/device";

export function credential(claims: object = {}) {
  const accountId = "test-owner";
  const data = Buffer.from(
    JSON.stringify({
      "https://api.openai.com/auth": {
        chatgpt_account_id: accountId,
        chatgpt_user_id: "test-user",
        ...claims,
      },
    }),
  ).toString("base64url");
  return {
    type: "oauth" as const,
    accountId,
    access: `synthetic.${data}.signature`,
    expires: Date.now() + 3600000,
    refresh: "synthetic-refresh-only",
  };
}

export function fakeLogin({
  ready = async () => {},
  open = () => true,
  url = authorizeUrl,
  page = devicePage,
  token = credential(),
}: {
  ready?: () => Promise<void>;
  open?: Login["open"];
  url?: string;
  page?: string;
  token?: ReturnType<typeof credential>;
} = {}): Login {
  return {
    open,
    oauth: {
      async login(interaction) {
        const method = await interaction.prompt({
          type: "select",
          message: "Choose",
          options: [
            { id: "browser", label: "Browser" },
            { id: "device_code", label: "Device" },
          ],
        });
        if (method === "browser") interaction.notify({ type: "auth_url", url });
        else if (method === "device_code")
          interaction.notify({
            type: "device_code",
            verificationUri: page,
            userCode: "TEST-CODE",
          });
        else throw Error();
        await ready();
        return token;
      },
      async refresh() {
        return token;
      },
    },
  };
}
