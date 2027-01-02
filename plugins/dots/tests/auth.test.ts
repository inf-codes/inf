import { expect, test } from "bun:test";
import { authorize, chatGPTBase, session } from "../auth";
import { companion } from "../service";
import { authorizeUrl, credential, devicePage, fakeLogin } from "./fake-login";

test("the browser flow opens one state-checked callback and device login stays available when open fails", async () => {
  for (const device of [false, true]) {
    const prompts: object[] = [];
    const links: string[] = [];
    const token = credential();
    const account = await authorize(
      device,
      (data) => prompts.push(data),
      fakeLogin({
        token,
        open(url) {
          links.push(url);
          return !device;
        },
      }),
    );
    expect(links).toEqual([device ? devicePage : authorizeUrl]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject(
      device ? { mode: "device", code: "TEST-CODE" } : { mode: "browser" },
    );
    expect(JSON.stringify(prompts)).not.toContain(token.access);
    expect(JSON.stringify(prompts)).not.toContain(token.refresh);
    expect(account.account).toMatchObject({
      base: chatGPTBase,
      account: token.accountId,
      user: "test-user",
    });
  }
  await expect(
    authorize(false, () => {}, fakeLogin({ open: () => false })),
  ).rejects.toThrow();
});

test("reject unrelated sign-in pages, invalid callbacks and missing PKCE without opening external links", async () => {
  const opened: string[] = [];
  const open = (url: string) => {
    opened.push(url);
    return true;
  };
  for (const url of [
    authorizeUrl.replace("auth.openai.com", "other.example"),
    authorizeUrl.replace("auth.openai.com", "name@auth.openai.com"),
    authorizeUrl.replace("https:", "http:"),
    authorizeUrl.replace("1455", "3333"),
    authorizeUrl.replace("S256", "plain"),
    authorizeUrl.replace("state=test", "state="),
    `${authorizeUrl}&redirect_uri=https%3A%2F%2Fother.example`,
    `${authorizeUrl}#anything`,
  ])
    await expect(
      authorize(false, () => {}, fakeLogin({ url, open })),
    ).rejects.toThrow();
  await expect(
    authorize(
      true,
      () => {},
      fakeLogin({ open, page: "https://other.example/" }),
    ),
  ).rejects.toThrow();
  expect(opened).toEqual([]);
});

test("refresh preserves the original owner, account and service", async () => {
  const fresh = credential();
  const current = await session(fresh, () => {
    throw Error("unexpected refresh");
  });
  expect(current.account.account).toBe(fresh.accountId);
  expect(current.replacement).toBeUndefined();
  const old = { ...fresh, expires: Date.now() - 1 };
  const next = { ...credential(), refresh: "new-rotated-token" };
  const rotated = await session(old, () => fakeLogin({ token: next }));
  expect(rotated.account.user).toBe("test-user");
  expect(JSON.parse(rotated.replacement ?? "null")).toEqual(next);
  for (const token of [
    credential({ chatgpt_account_is_fedramp: true }),
    credential({ chatgpt_user_id: "someone-else" }),
    credential({ chatgpt_account_id: "another-account" }),
    {
      ...credential({ chatgpt_account_id: "another-account" }),
      accountId: "another-account",
    },
    { ...credential(), expires: 1 },
    { ...credential(), access: "invalid" },
  ])
    await expect(session(old, () => fakeLogin({ token }))).rejects.toThrow();
});

test("the interactive helper only replaces the vault after verifying a personal account", async () => {
  const frame = {
    plugin: "inf.dots",
    method: "authorize",
    turnId: null,
    interactive: true,
    secret: { set: "dots", key: "account", value: null },
    input: { op: "signIn", device: false },
  };
  const token = credential();
  const login = () => fakeLogin({ token });
  const prompts: unknown[] = [];
  const rejected = await companion(
    frame,
    async () =>
      Response.json({ accounts: [{ id: token.accountId, structure: "team" }] }),
    login,
    (prompt) => prompts.push(prompt),
  );
  expect(rejected).toEqual({ status: 403, body: null });
  const accepted = await companion(
    frame,
    async (url) =>
      Response.json(
        url.endsWith("/check")
          ? { accounts: [{ id: token.accountId, structure: "personal" }] }
          : { items: [] },
      ),
    login,
    (prompt) => prompts.push(prompt),
  );
  expect(accepted.status).toBe(200);
  expect(
    JSON.parse(
      "$secret" in accepted && typeof accepted.$secret === "string"
        ? accepted.$secret
        : "null",
    ),
  ).toEqual(token);
  const publicData = JSON.stringify([rejected, accepted.body, prompts]);
  for (const secret of [token.access, token.refresh, authorizeUrl])
    expect(publicData).not.toContain(secret);
});
