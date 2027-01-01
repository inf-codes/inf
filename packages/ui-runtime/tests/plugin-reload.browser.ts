import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import manifest from "../../../plugins/chat-list/plugin.json";
import { watchPlugins } from "../watch-plugins";
import { desktopHarness } from "./browser";

test("local saves replace the open view and styles without reloading the document", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const root = join(home, "plugins");
  const write = (file: string, text: string) =>
    Bun.write(join(root, "chat-list", file), text);
  const ui = `
    import { useI18n } from "@inf.codes/ui-runtime";
    function List() {
      const { t } = useI18n();
      return <section id="edited"><h2>{t("title")}</h2><input aria-label="Local text"/></section>;
    }
    export default ui => ui.slots.add("workbench.sidebar/v1", List);
  `;
  let stop: (() => void) | undefined;
  try {
    await core.open("Local");
    // Replace just the native delivery channel. Use the normal desktop
    // host, plugin compiler, file watcher, registry and Core transport.
    await page.addInitScript(() => {
      window.__INF_PLUGIN_RELOAD__ = async (receive) => {
        window.addEventListener("test-edit", (event) =>
          receive((event as CustomEvent).detail),
        );
      };
    });
    await connect(page, core.call);
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await composer.fill("Draft in another plugin");
    const boot = await page.evaluate(() => performance.timeOrigin);
    await write("plugin.json", JSON.stringify(manifest));
    await write("ui.tsx", ui);
    await write("style.css", "#edited { padding: 11px }");
    await write("locales/en.json", '{"title":"First edit"}');
    let delivery = Promise.resolve();
    const failed: unknown[] = [];
    stop = await watchPlugins(
      root,
      join(home, "client"),
      [],
      (edit) => {
        delivery = delivery.then(() =>
          page.evaluate((detail) => {
            window.dispatchEvent(new CustomEvent("test-edit", { detail }));
          }, edit),
        );
      },
      (_, error) => failed.push(error),
    );
    await delivery;
    await page.getByText("First edit", { exact: true }).waitFor();
    expect(await page.locator("aside #edited").count()).toBe(1);
    const input = page.getByLabel("Local text");
    await input.fill("Keep me");
    await write("style.css", "#edited { padding: 19px }");
    await page.waitForFunction(() => {
      const view = document.getElementById("edited");
      return !!view && getComputedStyle(view).paddingLeft === "19px";
    });
    expect(await input.inputValue()).toBe("Keep me");
    await write("locales/en.json", '{"title":"Updated translation"}');
    await page.getByText("Updated translation", { exact: true }).waitFor();
    const invalid = page.waitForEvent("console", (message) =>
      message.text().includes("[plugins] Could not update inf.chat-list"),
    );
    await write("ui.tsx", 'export default () => { throw Error("bad setup"); }');
    await write("style.css", "#edited { padding: 23px }");
    await invalid;
    expect(
      await page
        .locator("#edited")
        .evaluate((el) => getComputedStyle(el).paddingLeft),
    ).toBe("19px");
    await write(
      "ui.tsx",
      ui.replace("workbench.sidebar/v1", "workbench.bottom/v1"),
    );
    await page.locator("aside #edited").waitFor({ state: "detached" });
    expect(await page.locator("#edited").count()).toBe(1);
    expect(
      await page
        .locator("#edited")
        .evaluate((el) => getComputedStyle(el).paddingLeft),
    ).toBe("23px");
    expect(await composer.inputValue()).toBe("Draft in another plugin");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(boot);
    expect(await page.locator('[data-view="inf.chat-list"]').count()).toBe(1);
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((key) =>
          key.endsWith(".inf.chat-list"),
        ),
      ),
    ).toEqual([]);
    expect(failed).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    stop?.();
    await browser.close();
    await core.stop();
  }
}, 30000);
