import { expect, test } from "bun:test";
import { productionCatalog, start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("the launcher refreshes a visible 1.3.0 host without duplicating native checks", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start(undefined, productionCatalog);
  try {
    for (const host of ["disabled", "local", "native", "legacy"]) {
      const page = await browser.newPage();
      let checks = 0;
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { value: true });
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
      });
      await connect(page, async (method, params) => {
        if (method === "market.refresh") {
          checks++;
          return {};
        }
        const result = await core.call(method, params);
        if (method === "state.snapshot")
          result.official =
            host === "disabled"
              ? undefined
              : {
                  active: 2,
                  pending: null,
                  failed: false,
                  ...(host === "local" && {
                    localOnly: true,
                    refreshIntervalSeconds: 0,
                  }),
                  ...(host === "native" && { refreshIntervalSeconds: 60 }),
                };
        return result;
      });
      await page
        .getByRole("button", { name: "Plugins", exact: true })
        .waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      expect(checks).toBe(0);
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: false });
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("online"));
        window.dispatchEvent(new Event("focus"));
      });
      if (host === "legacy") await expect.poll(() => checks).toBe(1);
      await page.close();
      expect(checks).toBe(host === "legacy" ? 1 : 0);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
