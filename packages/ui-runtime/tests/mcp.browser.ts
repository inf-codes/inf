import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("MCP keeps the profile and client switches independent across layout changes", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  try {
    await page.addInitScript(() => {
      localStorage.setItem("inf.codes.locale", "ru");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            document.documentElement.dataset.copied = value;
          },
        },
      });
    });
    await connect(page, core.call);
    await button("Настройки").click();
    await button("MCP").click();
    const profile = page.getByRole("switch", {
      name: "Разрешить сообщения и ответы",
    });
    const client = page.getByRole("switch", { name: /--allow-write/ });
    const adapter = input("Файл адаптера");
    const folder = input("Папка профиля Core");
    const config = input("Конфигурация клиента MCP");
    const adapterPath = "/Users/demo/Inf checkout/plugins/mcp/stdio.ts";
    const folderPath = "/Users/demo/Library/Application Support/Inf/Профиль";
    const args = [adapterPath, "--profile", folderPath];
    const clientArgs = async () =>
      JSON.parse(await config.inputValue()).mcpServers.inf.args;
    await adapter.fill("~/stdio.ts");
    await folder.fill(folderPath);
    expect(await adapter.getAttribute("aria-invalid")).toBe("true");
    expect(await config.count()).toBe(0);
    await adapter.fill(adapterPath);
    expect(await clientArgs()).toEqual(args);
    expect(await client.count()).toBe(0);
    await profile.click();
    await client.waitFor();
    expect(await client.isChecked()).toBe(false);
    expect(await clientArgs()).toEqual(args);
    expect((await client.boundingBox())?.x).toBe(
      (await profile.boundingBox())?.x,
    );
    expect((await adapter.boundingBox())?.x).toBe(
      (await folder.boundingBox())?.x,
    );

    await page.setViewportSize({ width: 320, height: 720 });
    await client.click();
    expect(await clientArgs()).toEqual([...args, "--allow-write"]);
    const copy = button("Скопировать конфигурацию");
    const field = await adapter.boundingBox();
    if (!field) throw Error("Missing adapter field");
    for (const control of [folder, copy, config]) {
      expect(await control.boundingBox()).toMatchObject({
        x: field.x,
        width: field.width,
      });
    }
    await copy.click();
    await button("Скопировано").waitFor();
    expect(
      await page.evaluate(() => document.documentElement.dataset.copied),
    ).toBe(await config.inputValue());

    await profile.click();
    await client.waitFor({ state: "hidden" });
    expect(await clientArgs()).toEqual(args);
    await profile.click();
    await client.waitFor();
    expect(await client.isChecked()).toBe(false);
    expect(await clientArgs()).toEqual(args);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined });
    });
    await copy.click();
    await page.getByText("Скопируйте выделенный JSON вручную.").waitFor();
    expect(
      await config.evaluate(
        (el: HTMLTextAreaElement) =>
          el.selectionStart === 0 && el.selectionEnd === el.value.length,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
