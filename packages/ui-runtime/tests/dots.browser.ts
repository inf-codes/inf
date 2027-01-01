import { expect, test } from "bun:test";
import { join } from "node:path";
import { credentials, dotsHost, oauth } from "../../../apps/core/tests/dots-fixture";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test.skipIf(process.platform === "win32")(
  "Dots connects from Settings, then reconnects with one click and no credentials in plugin RPCs",
  async () => {
    const { browser, connect, errors } = await desktopHarness();
    const { core, requests, confirm } = await dotsHost();
    const page = browser.pages()[0];
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const capture = async (label: string) => {
      if (Bun.env.INF_DOTS_CAPTURE)
        await page.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, `${label}.png`),
          animations: "disabled",
        });
    };
    const writes: string[] = [];
    const calls: string[] = [];
    let leaked = false;
    try {
      await connect(page, async (method, params) => {
        const rpc = params as { plugin: string; method: string; key: string };
        if (method === "secrets.set") writes.push(rpc.key);
        else if (JSON.stringify(params).includes(credentials.access))
          leaked = true;
        if (method === "plugin.call" && rpc.plugin === "inf.dots")
          calls.push(rpc.method);
        const result=await core.call(method, params);
        const wire=JSON.stringify([params,result]);
        if([oauth.access,oauth.refresh,credentials.account,credentials.user].some(value=>wire.includes(value))) leaked=true;
        return result;
      });
      await button("Settings").click();
      await button("Dots").click();
      const start = button("Sign in with ChatGPT");
      await start.waitFor();
      expect(
        await page
          .getByText(/inf-dots|mkdir|bun build|dots\.json|Restart Inf/)
          .count(),
      ).toBe(0);
      expect(await requests()).toEqual([]);
      await capture("start");
      await start.focus();
      await page.keyboard.press("Enter");
      const pending=page.getByText("Check your browser to finish signing in.", {exact:true});
      await pending.waitFor();
      await capture("waiting");
      expect(await page.getByLabel("Service URL").count()).toBe(0);
      expect(await page.locator("input[type=password]").count()).toBe(0);
      expect(await requests()).toEqual([]);
      await page.setViewportSize({width:320,height:740});
      await capture("narrow");
      expect(await pending.evaluate(el=>{
        const row=el.closest(".ui-row");
        return row && row.scrollWidth <= row.clientWidth && row.getBoundingClientRect().right<=innerWidth;
      })).toBe(true);
      await button("Use a device code").click();
      await page.getByText("TEST-CODE",{exact:true}).waitFor();
      await capture("device");
      await button("Cancel").click();
      await start.waitFor();
      expect(await requests()).toEqual([]);
      expect((await core.plugin("inf.dots","status")).token).toBe(false);
      await page.setViewportSize({ width: 1200, height: 800 });
      await start.click();
      await pending.waitFor();
      await confirm();
      await button("Refresh directory").waitFor();
      expect(await requests()).toHaveLength(2);
      expect(writes).toEqual([]);
      expect(leaked).toBe(false);
      const visible=await page.evaluate(() => JSON.stringify([localStorage,sessionStorage,document.body.textContent]));
      for(const token of [oauth.access, oauth.refresh,credentials.account,credentials.user,"TEST-CODE"]) expect(visible).not.toContain(token);
      const choice = page.getByLabel("Default Dot", { exact: true });
      await choice.getByText("Robin").waitFor();
      await capture("connected");
      await choice.click();
      await page.getByRole("option", { name: "Kai" }).click();
      await button("Save default").click();
      await expect
        .poll(async () => (await core.plugin("inf.dots", "status")).selected)
        .toBe("two");
      await button("Refresh directory").click();
      await expect.poll(async () => (await requests()).length).toBe(4);
      await choice.getByText("Kai").waitFor();
      await button("Disconnect").click();
      await button("Connect Dots").waitFor();
      await button("Appearance").click();
      await button("Dark").click();
      await button("General").click();
      await page.locator("#interface-language").click();
      await page.getByRole("option", { name: "Русский", exact: true }).click();
      await page.locator('html[lang="ru"]').waitFor();
      await button("Dots").click();
      const reconnect = button("Подключить Dots");
      await reconnect.waitFor();
      await capture("ru");
      calls.length = 0;
      await reconnect.click();
      await button("Обновить список").waitFor();
      expect(
        calls.filter((method) => method !== "status" && method !== "catalog"),
      ).toEqual(["refresh"]);
      expect(writes).toEqual([]);
      expect((await requests()).every((line) => line.startsWith("GET "))).toBe(
        true,
      );
      expect((await core.plugin("inf.dots", "status")).selected).toBe("one");
      await capture("ru-connected");
      expect(errors).toEqual([]);
    } catch (error) {
      await capture("failure");
      throw error;
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  60000,
);

test.skipIf(process.platform === "win32")(
  "a paired phone can connect with host credentials but cannot enter or receive them",
  async () => {
    const { browser, page, errors, connect } = await mobileHarness();
    const { core, requests } = await dotsHost();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const secretCalls: string[] = [];
    let exposed = false;
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await connect(async (method, args) => {
        if (method === "network.list")
          return {
            mobile: true,
            configured: true,
            deviceId: "phone",
            peers: [{ deviceId: "desktop", role: "node", online: true }],
          };
        if (method.startsWith("secrets.")) secretCalls.push(method);
        if (method !== "network.call") throw Error(method);
        const call = args as { peer: string; method: string; params: object };
        if (call.peer !== "desktop") throw Error("Wrong host");
        if (call.method.startsWith("secrets.")) secretCalls.push(call.method);
        const reply = await core.call(call.method, call.params);
        if (JSON.stringify([args, reply]).includes(credentials.access))
          exposed = true;
        return reply;
      });
      // Wait until the bridge has switched from the local offline shell to the host.
      await page.getByText("desktop", { exact: true }).first().waitFor();
      await button("Settings").tap();
      await page
        .getByLabel("Settings section", { exact: true })
        .filter({ visible: true })
        .last()
        .tap();
      await page.getByRole("option", { name: "Dots", exact: true }).tap();
      await button("Connect Dots").tap();
      await page
        .getByText(/Sign in to ChatGPT in Settings → Dots on the host computer/)
        .waitFor();
      expect(await page.locator("input[type=password]").count()).toBe(0);
      expect(await requests()).toEqual([]);
      await core.call("secrets.set", {
        set: "dots",
        key: "account",
        expectedRevision: 0,
        value: JSON.stringify(credentials),
      });
      // Completing setup on the host should wake the already open page.
      await core.plugin("inf.dots", "refresh", {
        expectedRevision: 0,
        secretRevision: 1,
        connect: true,
      });
      await button("Refresh directory").waitFor();
      expect(await requests()).toHaveLength(2);
      await button("Disconnect").tap();
      await button("Connect Dots").tap();
      await button("Refresh directory").waitFor();
      expect(await requests()).toHaveLength(4);
      expect(exposed).toBe(false);
      expect(secretCalls).toEqual([]);
      expect(errors).toEqual([]);
    } catch (error) {
      if (Bun.env.INF_DOTS_CAPTURE)
        await page.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, "phone-error.png"),
          animations: "disabled",
        });
      throw error;
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);
