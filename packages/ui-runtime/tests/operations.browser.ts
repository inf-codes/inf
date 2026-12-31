import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { newProfile, start, target } from "../../../apps/core/tests/harness";
import { desktopHarness, startRelay } from "./browser";

test("local secrets require a source grant, queued jobs move to a peer, remote settings hide secrets", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const relay = startRelay();
  const url = new TextDecoder()
    .decode((await relay.stdout.getReader().read()).value)
    .trim();
  const deskProfile = newProfile();
  const laptopProfile = newProfile();
  const provision = Bun.spawnSync([
    join(
      target,
      "debug",
      process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
    ),
    "provision",
    url,
    `node:desk=${deskProfile}`,
    `node:laptop=${laptopProfile}`,
  ]);
  const desk = start(deskProfile);
  const laptop = start(laptopProfile);
  try {
    expect(provision.exitCode).toBe(0);
    const a = browser.pages()[0];
    const b = await browser.newPage();
    await connect(a, desk.call);
    await connect(b, laptop.call);
    const button = (page: Page, name: string) =>
      page.getByRole("button", { name, exact: true });
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      a.screenshot({ path: join(home, `${name}.png`), animations: "disabled" });
    for (const page of [a, b]) {
      await button(page, "Settings").click();
      await button(page, "Secrets").click();
      await page
        .getByRole("combobox", { name: "Plugin", exact: true })
        .selectOption("inf.automation");
      await page.getByLabel("Key", { exact: true }).fill("TOKEN");
      await page.getByText("Not set · Revision 0").waitFor();
    }
    const canary = crypto.randomUUID();
    const ref = { plugin: "inf.automation", set: "personal", key: "TOKEN" };
    const password = a.getByLabel("New value");
    await password.fill(canary);
    await button(a, "Save secret").click();
    await a.getByText("Configured · Revision 1").waitFor();
    expect(await password.inputValue()).toBe("");
    await button(a, "Send secret").click();
    await a.getByText(/Delivery failed/).waitFor();
    await button(b, "Allow source").click();
    await b.getByText("Accepting updates from desk.").waitFor();
    await button(a, "Send secret").click();
    await a.getByText("Sent revision 1 to laptop.").waitFor();
    await button(b, "Check status").click();
    await b.getByText("Configured · Revision 1").waitFor();
    await shot("secrets-metadata");
    await button(a, "Remove").click();
    await button(a, "Confirm removal").click();
    await button(a, "Send removal").click();
    await a.getByText("Sent revision 2 to laptop.").waitFor();
    expect(await laptop.call("secrets.status", ref)).toEqual({
      ...ref,
      configured: false,
      revision: 2,
    });
    await button(b, "Revoke source").click();
    await b.getByText("Stopped accepting updates from desk.").waitFor();
    for (const node of [desk, laptop]) {
      expect(JSON.stringify(await node.call("state.snapshot"))).not.toContain(
        canary,
      );
      expect(
        JSON.stringify(await node.call("events.list", { after: 0 })),
      ).not.toContain(canary);
    }
    await password.fill(canary);
    await button(a, "Jobs").click();
    expect(await password.count()).toBe(0);
    await button(a, "Pause").click();
    await a.getByText("Schedule paused").waitFor();
    await button(a, "Resume").click();
    await button(a, "Pause").waitFor();
    await a.getByLabel("Parameters (JSON)").fill('{"label":"Queued from UI"}');
    await button(a, "Queue job").click();
    await a.getByText("Job queued.").waitFor();
    await a
      .getByRole("combobox", { name: "Transfer to", exact: true })
      .selectOption("laptop");
    await shot("queued-job");
    await button(a, "Transfer").click();
    await a.getByText("Transferred to laptop.").waitFor();
    expect((await laptop.call("jobs.list", {})).runs).toMatchObject([
      { status: "queued", params: { label: "Queued from UI" } },
    ]);
    await button(a, "Close settings").click();
    await button(a, "Devices").click();
    await button(a, "Use laptop").click();
    await button(a, "Settings").click();
    expect(await button(a, "Secrets").count()).toBe(0);
    await button(a, "Jobs").click();
    await button(a, "Cancel").click();
    await a.getByText("cancelled", { exact: true }).waitFor();
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Settings browser screenshots", home);
  } finally {
    await browser.close();
    await desk.stop();
    await laptop.stop();
    relay.kill();
    await relay.exited;
  }
}, 35000);
