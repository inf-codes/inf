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
      await page.bringToFront();
      await button(page, "Settings").click();
      await button(page, "Secrets").click();
      await page.getByText("No secrets yet").waitFor();
      expect(
        await page
          .getByRole("heading", { name: "Secrets", exact: true })
          .count(),
      ).toBe(1);
      expect(await page.getByRole("combobox", { name: "Plugin" }).count()).toBe(
        0,
      );
    }
    // Keep the node under test in the foreground. On Linux, Chrome can
    // throttle animation frames in a background tab to one per second.
    await a.bringToFront();
    const canary = crypto.randomUUID();
    const ref = { set: "personal", key: "TOKEN" };
    const password = a.getByLabel("Value", { exact: true });
    const row = a.getByRole("group", { name: "personal/TOKEN" });
    const add = async (set = "personal", key = "TOKEN") => {
      await button(a, "Add secret").click();
      const field = a.getByLabel("Set", { exact: true });
      expect(await field.inputValue()).toBe("personal");
      await field.fill(set);
      await a.getByLabel("Key", { exact: true }).fill(key);
      await password.fill(canary);
      await button(a, "Save secret").click();
    };
    await add();
    await row.getByText(/Revision 1/).waitFor();
    expect(await password.count()).toBe(0);
    expect(await row.innerText()).toContain("••••••••");
    await add("staging", "RELEASE_TOKEN");
    await button(a, "Edit staging/RELEASE_TOKEN").waitFor();
    const search = a.getByRole("searchbox", { name: "Search secrets" });
    await search.fill("staging");
    expect(await row.count()).toBe(0);
    await search.fill("no-match");
    await button(a, "Clear search").click();
    await row.waitFor();
    await shot("secrets-metadata");
    await add();
    await a.getByText(/This key already exists/).waitFor();
    expect(await password.inputValue()).toBe("");
    await button(a, "Cancel").click();
    await button(a, "Share personal/TOKEN").click();
    await button(a, "Send secret").click();
    await a.getByText(/Delivery failed/).waitFor();
    await b.bringToFront();
    await button(b, "Sharing").click();
    await b.getByLabel("Key", { exact: true }).fill("TOKEN");
    await b.getByText("Not set · Revision 0").waitFor();
    await button(b, "Allow source").click();
    await b.getByText("Accepting updates from desk.").waitFor();
    await a.bringToFront();
    await button(a, "Send secret").click();
    await a.getByText("Sent revision 1 to laptop.").waitFor();
    await shot("secrets-sharing");
    await button(a, "Done").click();
    await b.bringToFront();
    await button(b, "Check status").click();
    await b.getByText("Configured · Revision 1").waitFor();
    await a.bringToFront();
    await button(a, "Remove personal/TOKEN").click();
    await button(a, "Remove secret").click();
    await button(a, "Share removal").click();
    await button(a, "Send removal").click();
    await a.getByText("Sent revision 2 to laptop.").waitFor();
    expect(await laptop.call("secrets.status", ref)).toEqual({
      ...ref,
      configured: false,
      revision: 2,
    });
    await b.bringToFront();
    await button(b, "Revoke source").click();
    await b.getByText("Stopped accepting updates from desk.").waitFor();
    await a.bringToFront();
    await button(a, "Done").click();
    await add();
    await row.getByText(/Revision 3/).waitFor();
    await button(a, "Edit personal/TOKEN").click();
    const replacement = a.getByLabel("New value", { exact: true });
    expect(await replacement.inputValue()).toBe("");
    await shot("secrets-edit");
    await replacement.fill(`${canary}-v4`);
    await button(a, "Save secret").click();
    await row.getByText(/Revision 4/).waitFor();
    await button(a, "Edit personal/TOKEN").click();
    await replacement.fill(canary);
    await desk.call("secrets.set", {
      ...ref,
      value: `${canary}-v5`,
      expectedRevision: 4,
    });
    await button(a, "Save secret").click();
    await a.getByRole("dialog").getByRole("alert").waitFor();
    expect(await replacement.inputValue()).toBe("");
    expect(await desk.call("secrets.status", ref)).toEqual({
      ...ref,
      configured: true,
      revision: 5,
    });
    await a.keyboard.press("Escape");
    for (const page of [a, b]) {
      const result = await page.evaluate(() =>
        JSON.stringify([
          document.body.textContent,
          localStorage,
          sessionStorage,
        ]),
      );
      expect(result).not.toContain(canary);
    }
    for (const node of [desk, laptop]) {
      expect(JSON.stringify(await node.call("secrets.list"))).not.toContain(
        canary,
      );
      expect(JSON.stringify(await node.call("state.snapshot"))).not.toContain(
        canary,
      );
      expect(
        JSON.stringify(await node.call("events.list", { after: 0 })),
      ).not.toContain(canary);
    }
    await button(a, "Add secret").click();
    await password.fill(canary);
    await a.keyboard.press("Escape");
    await button(a, "Close settings").click();
    await button(a, "Automations").click();
    await button(a, "Jobs").click();
    expect(await password.count()).toBe(0);
    await button(a, "Pause").click();
    await a.getByText("Schedule paused").waitFor();
    await button(a, "Resume").click();
    await button(a, "Pause").waitFor();
    await a.getByText("Weekdays at 09:00 UTC", { exact: true }).waitFor();
    expect(await a.getByLabel("Parameters (JSON)").count()).toBe(0);
    expect(await a.getByRole("combobox", { name: "Worker" }).count()).toBe(0);
    expect(await button(a, "Queue job").count()).toBe(0);
    expect(await button(a, "Run now").count()).toBe(0);
    await shot("jobs");
    await button(a, "Ask in chat").click();
    await a
      .getByRole("main", { name: "Automations" })
      .waitFor({ state: "hidden" });
    expect(
      (await desk.call("jobs.list", {})).runs.filter(
        (run: { kind: string }) => run.kind === "once",
      ),
    ).toHaveLength(0);
    // A previous plugin request remains manageable, but Jobs cannot submit one.
    await desk.plugin("inf.automation", "enqueue", {
      label: "Existing report",
      dueAt: Date.now() + 300000,
      operationId: crypto.randomUUID(),
    });
    await button(a, "Automations").click();
    await button(a, "Jobs").click();
    await a
      .getByRole("combobox", { name: "Transfer to", exact: true })
      .selectOption("laptop");
    await shot("queued-job");
    await button(a, "Transfer").click();
    await a.getByText("Transferred to laptop.").waitFor();
    expect(
      (await laptop.call("jobs.list", {})).runs.filter(
        (run: { job: string }) => run.job === "report",
      ),
    ).toMatchObject([
      { status: "queued", params: { label: "Existing report" } },
    ]);
    await button(a, "Close Automations").click();
    await button(a, "Devices").click();
    await button(a, "Use laptop").click();
    await button(a, "Settings").click();
    expect(await button(a, "Secrets").count()).toBe(0);
    await button(a, "Close settings").click();
    await button(a, "Automations").click();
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
}, 75_000);
