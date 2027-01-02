import { writeFileSync } from "node:fs";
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
const helper = {
  id: "one",
  display_name: "Robin",
  messaging_room_id: room,
  active_root_thread_id: "synthetic-thread",
  avatar_manifest: {
    schema_version: 1,
    appearance: {
      schemaVersion: 5,
      shape: "frog",
      color: "green",
      eyes: "open",
      eyewear: "none",
      accessories: ["bowtie"],
      sourceCharacter: { name: "Todd", id: "todd" },
      private: "omit-me",
    },
  },
};
const member = "dot-member";
export function login() {
  return fakeLogin({
    open: (url) => {
      // Capture the simulated OAuth handoff. Never launch a system browser.
      if (url.startsWith("https://relay.inf.codes/dots/oauth/authorize?"))
        writeFileSync(join(Bun.env.HOME as string, "mcp-open"), url, {
          mode: 0o600,
        });
      return true;
    },
    ready: async () => {
      const approval = Bun.file(join(Bun.env.HOME as string, "approve"));
      while (!(await approval.exists())) await Bun.sleep(20);
      if ((await approval.text()) !== "approve") throw Error();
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
    headers.get("Authorization") !==
      `Bearer ${signedIn ? oauth.access : credentials.access}` ||
    headers.get("ChatGPT-Account-Id") !== credentials.account ||
    init.redirect !== "error"
  )
    return new Response(null, { status: 403 });
  if (
    signedIn &&
    (path.startsWith("ps/plugins/") || path.startsWith("aip/connectors/"))
  ) {
    const file = Bun.file(join(home, "mcp-fixture.json"));
    if (!(await file.exists())) return new Response(null, { status: 404 });
    const responses = await file.json();
    if (Object.hasOwn(responses, path)) return Response.json(responses[path]);
    return new Response(null, { status: 404 });
  }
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
        {
          id: "two",
          display_name: "Kai",
          messaging_room_id: "2".repeat(32),
          avatar_manifest: {
            schema_version: 1,
            appearance: {
              schemaVersion: 5,
              shape: "heart",
              color: "#da68a5",
              eyes: "open",
              eyewear: "round",
              accessories: [],
            },
          },
        },
      ],
    });
  if (path === "tbo/one") return Response.json(helper);
  if (signedIn && init.method === "POST") {
    if (path === "tbo/one/voice/calls") {
      const { sdp } = JSON.parse(String(init.body));
      if (!sdp.includes("m=audio") || sdp.includes("m=video"))
        return new Response(null, { status: 400 });
      return new Response(await Bun.file(join(home, "answer.sdp")).text(), {
        headers: {
          location: "/tbo/one/voice/calls/rtc_fixture",
          "OpenAI-Root-Thread-ID": helper.active_root_thread_id,
          "OpenAI-Voice-Attachment-Owner": "client",
        },
      });
    }
    if (
      ["attach", "stop"].some(
        (action) => path === `tbo/one/voice/calls/rtc_fixture/${action}`,
      ) &&
      init.body === undefined
    )
      return new Response(null, { status: 204 });
  }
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
    const items = (await receipt.exists()) ? await receipt.json() : [];
    const at = Date.parse("2026-03-16T08:03:00Z") + 1000 * items.length;
    const control = body.content.text.startsWith("Inf Control · ");
    const sent = {
      id: items.length ? `receipt-${items.length}` : "receipt",
      role: "user",
      request_id: body.request_id,
      account_user_id: credentials.user,
      content: body.content,
      created_at: new Date(at).toISOString(),
    };
    const action = Bun.file(join(home, "proposal.json"));
    const proposals = (await action.exists()) ? await action.json() : [];
    const command = proposals[items.length / 2];
    // A dependent action can only use the chat that Core actually returned.
    // Fail the simulated service if Inf posts a request without a result.
    if (command?.actions?.[0]?.chat === "$created") {
      const report = JSON.parse(
        sent.content.text.split("\n\nInf · ")[1].split("\n")[0],
      );
      const created = report.find(
        (item: { action: string }) => item.action === "create",
      );
      if (!created?.items?.[0]?.chatId) throw Error("Missing created chat ID");
      command.actions[0].chat = created.items[0].chatId;
    }
    const reply =
      command && control
        ? JSON.stringify({ request: sent.request_id, ...command })
        : "Ready.";
    items.push(sent, {
      id: `reply-${sent.id}`,
      role: "user",
      account_user_id: member,
      content: { text: reply },
      created_at: new Date(at + 1000).toISOString(),
    });
    await Bun.write(receipt, JSON.stringify(items));
    return Response.json(sent);
  }
  if (path === `${prefix}/messages?limit=20`) {
    const items = (await receipt.exists()) ? await receipt.json() : [];
    return Response.json({
      items: items.slice(-20).reverse(),
    });
  }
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
  frame.interactive || frame.method === 'connector' ? companion(frame, service, login, prompt) : dispatch(frame, prompt)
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
    confirm: (accepted = true) =>
      Bun.write(join(home, "approve"), accepted ? "approve" : "reject"),
    requests: async () =>
      (await log.exists()) ? (await log.text()).trim().split("\n") : [],
  };
}
