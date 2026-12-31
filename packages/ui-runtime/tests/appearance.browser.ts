import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("appearance and syntax choices survive navigation, media changes and reload", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  try {
    await core.open();
    await connect(page, core.call);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Settings").waitFor();
    expect(
      await page.evaluate(async () => {
        await document.fonts.ready;
        const body = getComputedStyle(document.body);
        const list = document.createElement("ul");
        document.body.append(list);
        const styles = getComputedStyle(list);
        return [
          body.fontFamily.includes("Geist Variable"),
          (await document.fonts.load('13px "Geist Variable"', "Чаты Chats"))
            .length > 0,
          styles.listStyleType,
          styles.margin,
          styles.padding,
        ];
      }),
    ).toEqual([true, true, "none", "0px", "0px"]);
    await page.keyboard.press("ControlOrMeta+Comma");
    await button("Appearance").click();
    await page.waitForTimeout(330);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Settings appearance evidence", home);
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: [home, "appearance.png"].join("/"),
        animations: "disabled",
      });
    await button("OLED").click();
    await page
      .getByLabel("Syntax highlighting", { exact: true })
      .filter({ visible: true })
      .last()
      .click();
    await page.getByRole("option", { name: "Dracula" }).click();
    await page.emulateMedia({ colorScheme: "light" });
    await page
      .locator('html.dark[data-theme="oled"][data-code-theme="dracula"]')
      .waitFor();
    await button("Close settings").click();
    await page.reload();
    await button("Settings").click();
    await button("Appearance").click();
    expect(await button("OLED").getAttribute("aria-pressed")).toBe("true");
    await page.getByText("Dracula", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: [home, "phone.png"].join("/"),
        animations: "disabled",
      });
    await button("Purple").click();
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--background"),
      ),
    ).toBe("#1e172c");
    await button("System").click();
    await page
      .getByLabel("Syntax highlighting", { exact: true })
      .filter({ visible: true })
      .last()
      .click();
    await page.getByRole("option", { name: "Match app theme" }).click();
    await page
      .locator("html:not(.dark,[data-theme],[data-code-theme])")
      .waitFor();
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--background"),
      ),
    ).toBe("");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
