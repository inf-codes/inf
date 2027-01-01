import { appendFile, chmod, copyFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { credential, fakeLogin } from "../../../plugins/dots/tests/fake-login";

export const oauth = credential();
const chat = "https://chatgpt.com/backend-api/";
export const credentials = {
  base: "https://service.example/dots/",
  account: "test-owner",
  user: "test-user",
  access: "synthetic-dots-access",
};

const room = "1".repeat(32);
const helper = { id: "one", display_name: "Robin", messaging_room_id: room };
const member = "dot-member";
export function login() {
  return fakeLogin({
    ready: async () => {
      const approval = Bun.file(join(Bun.env.HOME as string, "approve"));
      while (!(await approval.exists())) await Bun.sleep(20);
      if (await approval.text() !== "approve") throw Error();
    },
  });
}

// Replace fetch only in the test child. Exercise the real packaged dispatch,
// adapter and Core IPC without a listening socket or an external account.
export async function service(url: string, init: RequestInit) {
  const home = Bun.env.HOME as string;
  const signedIn = url.startsWith(chat);
  const base = signedIn ? chat : credentials.base;
  const headers = new Headers(init.headers);
  const path = url.slice(base.length);
  await appendFile(join(home, "requests"), `${init.method} ${path}\n`);
  if (
    !url.startsWith(base) ||
    headers.get("Authorization") !== `Bearer ${signedIn ? oauth.access : credentials.access}` ||
    headers.get("ChatGPT-Account-Id") !== credentials.account ||
    init.redirect !== "error"
  )
    return new Response(null, { status: 403 });
  if (path === "wham/accounts/check")
    return Response.json({
      accounts: [{ id: credentials.account, structure: "personal" }],
    });
  if (path === "tbo?limit=25&include_room_preview=false")
    return Response.json({
      items: [
        {
          id: "paused",
          display_name: "Ash",
          messaging_room_id: "3".repeat(32),
          is_paused: true,
        },
        helper,
        { id: "two", display_name: "Kai", messaging_room_id: "2".repeat(32) },
      ],
    });
  if (path === "tbo/one") return Response.json(helper);
  const prefix = `messaging/rooms/${room}`;
  if (path === prefix)
    return Response.json({
      id: room,
      aeon_id: helper.id,
      membership_status: "active",
      members: [
        { account_user_id: credentials.user },
        { account_user_id: member, aeon_id: helper.id },
      ],
    });
  const receipt = Bun.file(join(home, "receipt.json"));
  if (path === `${prefix}/messages` && init.method === "POST") {
    const body = JSON.parse(String(init.body));
    const sent = {
      id: "receipt",
      role: "user",
      request_id: body.request_id,
      account_user_id: credentials.user,
      content: body.content,
      created_at: "2026-03-16T08:03:00Z",
    };
    await Bun.write(receipt, JSON.stringify(sent));
    return Response.json(sent);
  }
  if (path === `${prefix}/messages?limit=20`)
    return Response.json({
      items: (await receipt.exists())
        ? [
            await receipt.json(),
            {
              id: "reply",
              role: "user",
              account_user_id: member,
              content: { text: "Ready." },
              created_at: "2026-03-16T08:03:01Z",
            },
          ]
        : [],
    });
  throw Error("Unexpected request");
}

export async function dotsHost() {
  const { executable, newProfile, root, start } = await import("./harness");
  const home = await realpath(newProfile());
  const binary = join(home, "inf-core");
  const worker = join(home, "inf-voice");
  await copyFile(executable, binary);
  await Bun.write(
    worker,
    `#!${process.execPath} --no-env-file
import { service, login } from ${JSON.stringify(import.meta.path)};
import { companion } from ${JSON.stringify(join(root, "plugins/dots/service.ts"))};
import { serve, dispatch } from ${JSON.stringify(join(root, "scripts/voice/companions.ts"))};
globalThis.fetch = service;
await serve((frame, prompt) =>
  frame.interactive ? companion(frame, service, login, prompt) : dispatch(frame, prompt)
);`,
  );
  await chmod(worker, 0o700);
  const core = start(
    undefined,
    undefined,
    { ...process.env, HOME: home },
    binary,
  );
  const log = Bun.file(join(home, "requests"));
  return {
    core,
    home,
    confirm: (accepted = true) => Bun.write(join(home, "approve"), accepted ? "approve" : "reject"),
    requests: async () =>
      (await log.exists()) ? (await log.text()).trim().split("\n") : [],
  };
}
