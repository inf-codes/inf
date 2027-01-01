import { expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import {
  executable,
  newProfile,
  root,
  start,
} from "../../../apps/core/tests/harness";

test("signed, independently built chat list preserves the draft and active turn", async () => {
  const home = newProfile();
  const client = join(home, "client");
  const source = join(home, "chat-list");
  const env = {
    ...process.env,
    INF_VIEW_KEY_DIR: home,
    INF_VIEW_CATALOG: join(home, "catalog"),
    INF_VIEW_DIST: client,
  };
  function build(...args: string[]) {
    const proc = Bun.spawnSync(["bun", "--no-macros", ...args], {
      env,
      cwd: root,
    });
    if (proc.exitCode) throw Error(proc.stderr.toString());
  }
  build("packages/ui-runtime/publisher.ts");
  build("packages/ui-runtime/build.ts");
  async function hashes() {
    return Promise.all(
      [
        executable,
        join(client, "host.js"),
        join(client, "inf.chat-list.js"),
      ].map(async (file) =>
        new Bun.CryptoHasher("sha256")
          .update(await Bun.file(file).arrayBuffer())
          .digest("hex"),
      ),
    );
  }
  const original = await hashes();
  const repo = join(home, "sample");
  expect(Bun.spawnSync(["git", "init", "--quiet", repo]).exitCode).toBe(0);
  const manifest = await Bun.file(
    join(root, "plugins/chat-list/plugin.json"),
  ).json();
  const [major, minor] = manifest.version.split(".");
  const version = `${major}.${Number(minor) + 1}.0`;
  await Bun.write(
    join(source, "plugin.json"),
    JSON.stringify({ ...manifest, version }),
  );
  // A separate implementation. It only consumes the public module and slots.
  await Bun.write(
    join(source, "ui.tsx"),
    `
    import {defineView,useCore} from "@inf.codes/ui-runtime";
    function List({openChat,openRepository}) {
      const {state}=useCore();
      return <nav className="flex flex-1 flex-col p-[19px]">
        <h2>Conversations</h2>
        {state.chats.map(c=><button className="block text-brand py-2.5" type="button" key={c.id} onClick={()=>openChat(c.id)}>{c.title}</button>)}
        <button type="button" onClick={openRepository}>Open another</button>
      </nav>;
    }
    export default defineView(ui=>{
      ui.slots.add("workbench.sidebar/v1",List);
      ui.slots.add("workbench.header.actions/v1",()=>null);
      ui.slots.add("workbench.blank/v1",({chat,openChat})=><button onClick={()=>openChat(chat.id)}>Return</button>);
    });
  `,
  );
  await Bun.write(join(source, "style.css"), "@tailwind utilities;");
  const browser = await chromium.launchPersistentContext(
    join(home, "browser"),
    {
      channel: "chrome",
      headless: true,
      viewport: { width: 1200, height: 800 },
    },
  );
  const core = start();
  try {
    await core.useEchoFixture();
    const page = browser.pages()[0];
    const errors: string[] = [];
    const releases: string[] = [];
    const marketplaceCalls = new Set<string>();
    let feedOffline = false;
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(4000);
    await page.exposeFunction(
      "infBridge",
      async (cmd: string, args: { method: string; params: object }) => {
        if (cmd === "view_catalog") return releases;
        expect(cmd).toBe("call");
        if (args.method.startsWith("market.")) {
          marketplaceCalls.add(args.method);
          if (feedOffline) throw Error("Server feed offline");
        }
        return core.call(args.method, args.params);
      },
    );
    await page.addInitScript(() => {
      const target = window as unknown as {
        __TAURI__: unknown;
        infBridge: unknown;
      };
      target.__TAURI__ = { core: { invoke: target.infBridge } };
    });
    await page.goto(pathToFileURL(join(client, "index.html")).href);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    const shot = async (name: string) => {
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({ path: join(home, `${name}.png`) });
    };
    await button("Open repository").click();
    const dialog = page.getByRole("dialog", { name: "Add project" });
    await dialog.getByLabel("Project folder").fill(repo);
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await button("New chat in sample").waitFor();
    expect((await core.call("state.snapshot")).chats).toHaveLength(0);
    await message.fill("/wait");
    await message.press("Enter");
    await button("Stop").waitFor();
    await message.fill("Keep this draft");
    const before = await core.call("state.snapshot");
    expect(before.turns[0].status).toBe("running");
    await shot("before");
    build("packages/ui-runtime/build.ts", "--pack", "inf.chat-list", source);
    const signed = await Bun.file(
      join(home, "catalog/inf.chat-list.json"),
    ).text();
    releases.push(signed.replace("Conversations", "Forged"));
    await button("Plugins").click();
    await page.getByText(/Invalid publisher signature/).waitFor();
    expect(await button(`Update to ${version}`).count()).toBe(0);
    releases[0] = signed;
    feedOffline = true;
    await button("Check for updates").click();
    await button(`Update to ${version}`).waitFor();
    await page.getByText(/Server feed offline/).waitFor();
    feedOffline = false;
    await shot("permissions");
    await button(`Update to ${version}`).click();
    await button("Roll back").waitFor();
    await button("Close plugins").click();
    await page.getByText("Conversations", { exact: true }).waitFor();
    expect(await message.inputValue()).toBe("Keep this draft");
    expect(await core.call("state.snapshot")).toEqual(before);
    expect(await hashes()).toEqual(original);
    await shot("after");
    const updated = page.locator("nav").filter({ hasText: "Conversations" });
    expect(
      await updated.evaluate((el) => getComputedStyle(el).paddingTop),
    ).toBe("19px");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("aside").first().waitFor({ state: "hidden" });
    expect(await page.locator("aside").first().isVisible()).toBe(false);
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.reload();
    await page.getByText("Conversations", { exact: true }).waitFor();
    await button("Plugins").click();
    await button("Roll back").click();
    await button("Close plugins").click();
    await button("New chat in sample").waitFor();
    await button("Stop").click();
    await page.getByText("Stopped", { exact: true }).waitFor();
    expect([...marketplaceCalls]).toEqual(["market.list"]);
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE) console.info("UI update evidence", home);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
