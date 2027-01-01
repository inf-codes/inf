import { expect, test } from "bun:test";
import { join } from "node:path";
import { productionCatalog, start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("plugin catalog keeps tabs, filters and workspace state across desktop and phone layouts", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = start(undefined, productionCatalog);
  try {
    await core.open("Review the project");
    const page = browser.pages()[0];
    const offer = {
      id: "fixture.example",
      repository: "https://github.com/fixture/example",
      commit: "1234abcd",
      name: "Quick lookup",
      source: "community",
      description: "Search the local fixture",
      publisher: "fixture",
      version: "2.0.0",
      permissions: ["chats.read"],
      installed: null as string | null,
      enabled: false,
    };
    const installed: object[] = [];
    const folderPlugin = {
      id: "fixture.folder",
      version: "1.2.3",
      name: "Folder fixture",
      permissions: ["chats.read"],
      enabled: true,
      required: false,
    };
    const pickerCalls: object[] = [];
    let cancelPicker: () => void = () => {};
    let folderInstalled = false;
    let scanned = false;
    await connect(page, async (method, params) => {
      if (method === "plugins.installFolder") {
        pickerCalls.push(params);
        if (pickerCalls.length === 1)
          return new Promise<null>((resolve) => {
            cancelPicker = () => resolve(null);
          });
        if (pickerCalls.length === 2) throw Error("Invalid plugin folder");
        folderInstalled = true;
        return { id: folderPlugin.id, version: folderPlugin.version };
      }
      if (folderInstalled && method === "views.list") scanned = true;
      // Like Core, include community server manifests only while enabled.
      if (method === "state.snapshot") {
        const snapshot = await core.call(method, params);
        if (folderInstalled) snapshot.plugins.push(folderPlugin);
        if (offer.enabled)
          snapshot.plugins.push({
            id: offer.id,
            name: offer.name,
            version: offer.installed,
            permissions: offer.permissions,
            enabled: true,
          });
        return snapshot;
      }
      if (method === "market.list") return { revision: 123, plugins: [offer] };
      if (method === "market.install") {
        installed.push(params);
        offer.installed = offer.version;
        offer.enabled = true;
        return {};
      }
      if (method === "market.enable") {
        offer.enabled = (params as { enabled: boolean }).enabled;
        return {};
      }
      return core.call(method, params);
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    const search = page.getByLabel("Search plugins");
    const grid = page
      .getByRole("region", { name: "Chats", exact: true })
      .getByRole("list");
    const columns = () =>
      grid.evaluate(
        (el) => getComputedStyle(el).gridTemplateColumns.split(" ").length,
      );
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      page.screenshot({
        path: join(home, `market-${name}.png`),
        animations: "disabled",
      });
    await message.fill("Keep me");
    await button("Plugins").click();
    await button("Details for Quick lookup").waitFor();
    await button("Install from folder").waitFor();
    await shot("folder");
    expect(await columns()).toBe(3);
    const panel = page
      .getByRole("main", { name: "Plugins", exact: true })
      .locator(":scope > div")
      .first();
    expect(await panel.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe(
      "32px",
    );
    expect(await search.evaluate((el) => getComputedStyle(el).fontSize)).toBe(
      "13px",
    );
    const dark = async (name: string) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor();
      await shot(`${name}-dark`);
      await page.emulateMedia({ colorScheme: "light" });
      await page.locator("html:not(.dark)").waitFor();
    };

    const providerIds = [
      "inf.provider-acp",
      "inf.provider-antigravity",
      "inf.provider-claude",
      "inf.provider-codex",
      "inf.provider-freehand",
    ];
    const toggle = (id: string, action: string) =>
      page.getByRole("switch", { name: [action, id].join(" "), exact: true });
    // The unfiltered catalog previews six cards per category. Freehand and
    // other providers can be outside that preview, including after reload.
    async function showAgents() {
      const agents = page.getByRole("region", { name: "Agents", exact: true });
      await agents.waitFor();
      const expand = agents.getByRole("button", {
        name: "Show all",
        exact: true,
      });
      if (await expand.count()) await expand.click();
    }
    await showAgents();
    await button("Details for Freehand").waitFor();
    for (const id of providerIds) await toggle(id, "Disable").waitFor();
    expect(await button("Details for Test provider").count()).toBe(0);
    expect(await toggle("inf.projects", "Disable").count()).toBe(0);
    // The title, illustration, body and footer are a single hit target.
    // Hold the pointer down too: active transforms used to collapse the overlay.
    const composer = button("Details for Composer");
    const card = composer.locator("xpath=ancestor::li[1]");
    async function openComposer(x: number, y: number) {
      await card.scrollIntoViewIfNeeded();
      const bounds = await card.boundingBox();
      if (!bounds) throw Error("Composer card missing");
      await page.mouse.move(
        bounds.x + bounds.width * x,
        bounds.y + bounds.height * y,
      );
      await page.mouse.down();
      await page.waitForTimeout(170);
      await page.mouse.up();
      await page.getByRole("main", { name: "Composer" }).waitFor();
      await button("Close Composer").click();
      await composer.waitFor();
    }
    await openComposer(0.5, 0.53);
    await openComposer(0.12, 0.2);
    await openComposer(0.87, 0.8);
    await openComposer(0.96, 0.09);
    await composer.press("Enter");
    await button("Close Composer").click();
    await shot("desktop");
    await dark("desktop");
    expect(
      await page.getByRole("switch", { name: "Disable inf.workbench" }).count(),
    ).toBe(0);
    await button("Filter plugins").click();
    await page.getByRole("menuitemradio", { name: "Chats" }).click();
    await button("Details for Quick lookup").waitFor({ state: "hidden" });
    await button("Sort plugins").click();
    await page.getByRole("menuitemradio", { name: "Name Z–A" }).click();
    const titles = await grid
      .getByRole("button", { name: /^Details for/ })
      .allTextContents();
    expect(titles).toEqual([...titles].sort((a, b) => b.localeCompare(a)));
    await search.fill("chat");
    await button("Details for Chat list").click();
    const chatDetails = page.getByRole("main", {
      name: "Chat list",
      exact: true,
    });
    expect(
      await chatDetails
        .getByRole("link", { name: "Source code" })
        .getAttribute("href"),
    ).toBe("https://github.com/inf-codes/inf/tree/main/plugins/chat-list");
    await shot("detail");

    await dark("detail");
    const gallery = page.getByRole("region", { name: "Screenshots" });
    const enlarge = gallery.getByRole("button", { name: /^Enlarge/ });
    expect(await enlarge.count()).toBe(2);
    expect(
      await gallery
        .locator("img")
        .evaluateAll((images) =>
          images.every(
            (img) =>
              (img as HTMLImageElement).naturalWidth > 0 &&
              (img as HTMLImageElement).src.startsWith("data:image/webp"),
          ),
        ),
    ).toBe(true);
    await enlarge.first().click();
    const viewer = page.getByRole("dialog", { name: /Chat list on desktop/ });
    await viewer.waitFor();
    const expanded = viewer.getByRole("img");
    await button("Zoom in").click({ trial: true });
    const width = await expanded.evaluate((image) => image.clientWidth);
    expect(
      await viewer.evaluate((element) => element.clientWidth),
    ).toBeGreaterThanOrEqual(width);
    await shot("preview");
    await button("Zoom in").click();
    await button("Fit image").waitFor();
    expect(
      await expanded.evaluate((image) => image.clientWidth),
    ).toBeGreaterThan(width);
    await page.keyboard.press("ArrowRight");
    await page.getByRole("dialog", { name: /Chat list on phone/ }).waitFor();
    await button("Zoom in").waitFor();
    await button("Previous screenshot").click();
    await viewer.waitFor();
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });
    await button("Back to plugins").waitFor();
    await button("Back to plugins").click();
    expect(await search.inputValue()).toBe("chat");
    await button("Details for Chat messages").click();
    await button("Close Chat messages").click();
    await button("Chat list").waitFor();
    await page.keyboard.press("Escape");
    await button("Close Chat list").click();
    await search.fill("not matching anything");
    await button("Clear filters").click();

    await button("Details for Devices").click();
    expect(await gallery.getByRole("img", { name: /Devices on/ }).count()).toBe(
      2,
    );
    await button("Back to plugins").click();
    await button("Close Devices").click();
    await search.fill("lookup fixture");
    await button("Filter plugins").click();
    await page
      .getByRole("menuitemcheckbox", { name: "Installed only" })
      .click();
    await page.getByText("No matching plugins").waitFor();
    await button("Show all plugins").click();
    await button("Details for Quick lookup").click();
    const detail = page.getByRole("main", { name: "Quick lookup" });
    await detail.getByText("chats.read", { exact: true }).waitFor();
    await detail.getByText(offer.repository, { exact: true }).waitFor();
    expect(
      await detail
        .getByRole("link", { name: "Source code" })
        .getAttribute("href"),
    ).toBe(offer.repository);
    await detail.getByText(offer.commit, { exact: true }).waitFor();
    await button("Install").click();
    await page.getByRole("switch", { name: "Disable fixture.example" }).click();
    await page
      .getByRole("switch", { name: "Enable fixture.example" })
      .waitFor();
    expect(installed).toEqual([
      { id: offer.id, version: offer.version, revision: 123 },
    ]);
    expect(offer.enabled).toBe(false);
    // Simulate another client enabling a rolled-back package. Use a real
    // Core event to deliver its new snapshot while the detail tab stays open.
    offer.enabled = true;
    offer.installed = "1.0.0";
    await core.call("plugins.enable", { id: providerIds[0], enabled: false });
    await toggle(offer.id, "Disable").waitFor();
    await button("Update").waitFor();
    offer.enabled = false;
    await core.call("plugins.enable", { id: providerIds[0], enabled: true });
    await toggle(offer.id, "Enable").click();
    await toggle(offer.id, "Disable").waitFor();
    expect(offer.enabled).toBe(true);
    await button("Update").click();
    await button("Update").waitFor({ state: "hidden" });
    expect(offer.installed).toBe(offer.version);
    await button("Back to plugins").click();
    await button("Close Quick lookup").click();
    await search.fill("");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await columns()).toBe(1);
    await openComposer(0.7, 0.5);
    await shot("phone");
    await dark("phone");
    await button("Details for Chat list").click();
    await shot("phone-detail");
    await dark("phone-detail");
    await enlarge.last().click();
    await page.getByRole("dialog", { name: /Chat list on phone/ }).waitFor();
    await button("Zoom in").click();
    await button("Fit image").waitFor();
    await button("Close preview").click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(390);
    await button("Close plugins").click();
    expect(await message.inputValue()).toBe("Keep me");
    await page.keyboard.press("ControlOrMeta+Shift+p");
    await search.waitFor();
    await button("Check for updates").click();
    await page.getByText("No updates available.").waitFor();
    await page.keyboard.press("Escape");
    expect(await message.inputValue()).toBe("Keep me");

    await button("Settings").click();
    await page.keyboard.press("ControlOrMeta+Shift+p");
    await search.waitFor();
    await page.keyboard.press("Escape");
    await button("Close settings").click();
    await page.setViewportSize({ width: 1200, height: 800 });
    await button("Plugins").click();
    await showAgents();
    for (const id of providerIds) await toggle(id, "Disable").click();
    for (const id of providerIds) await toggle(id, "Enable").waitFor();
    const enabled = async () =>
      (await core.call("state.snapshot")).plugins
        .filter((plugin: { id: string }) => providerIds.includes(plugin.id))
        .map((plugin: { enabled?: boolean }) => plugin.enabled !== false);
    expect(await enabled()).toEqual(providerIds.map(() => false));
    await page.reload();
    await button("Plugins").click();
    await showAgents();
    for (const id of providerIds) await toggle(id, "Enable").waitFor();
    await shot("disabled");
    await dark("disabled");
    for (const id of providerIds) await toggle(id, "Enable").click();
    for (const id of providerIds) await toggle(id, "Disable").waitFor();
    expect(await enabled()).toEqual(providerIds.map(() => true));

    // The native picker must only run on an explicit click. Neither a
    // cancelled picker nor a failed validation should lose the user's search.
    const installFolder = button("Install from folder");
    await search.fill("unrelated filter");
    await installFolder.hover();
    expect(pickerCalls).toEqual([]);
    await installFolder.click();
    await expect.poll(() => pickerCalls.length).toBe(1);
    expect(await installFolder.isDisabled()).toBe(true);
    expect(await installFolder.getAttribute("aria-busy")).toBe("true");
    cancelPicker();
    await expect.poll(() => installFolder.isEnabled()).toBe(true);
    expect(await search.inputValue()).toBe("unrelated filter");
    expect(await page.getByRole("alert").count()).toBe(0);
    await installFolder.click();
    const invalid = page
      .getByRole("alert")
      .filter({ hasText: "Invalid plugin folder" });
    await invalid.waitFor();
    expect(await search.inputValue()).toBe("unrelated filter");
    await installFolder.click();
    await page
      .getByRole("main", { name: folderPlugin.name, exact: true })
      .waitFor();
    await invalid.waitFor({ state: "hidden" });
    await page
      .getByRole("status")
      .filter({ hasText: "Installed Folder fixture 1.2.3." })
      .waitFor();
    expect(pickerCalls).toEqual([{}, {}, {}]);
    expect(scanned).toBe(true);
    await button("Back to plugins").click();
    expect(await search.inputValue()).toBe("unrelated filter");
    await search.fill("");
    await button("Details for Folder fixture").waitFor();
    expect(errors).toEqual([]);
  } finally {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Marketplace browser screenshots", home);
    await browser.close();
    await core.stop();
  }
}, 60_000);
