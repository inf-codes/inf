import { join } from "node:path";
import { chromium } from "playwright-core";
import { newProfile, root } from "../../../apps/core/tests/harness";

/** Exercise the embedded Expo document and its message bridge without a server. */
export async function mobileHarness() {
  const home = newProfile();
  const build = Bun.spawnSync(["bun", "apps/mobile/embed.ts"], {
    cwd: root,
    env: { ...process.env, INF_MOBILE_DIST: home },
  });
  if (build.exitCode) throw Error(build.stderr.toString());
  const { html } = await Bun.file(join(home, "workbench.json")).json();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 951, height: 669 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  const origin = "https://mobile.inf.invalid/";
  async function connect(
    call: (method: string, params: object) => Promise<unknown>,
  ) {
    await page.route(origin, (route) =>
      route.fulfill({ contentType: "text/html", body: html }),
    );
    await page.exposeFunction("infPost", async (message: string) => {
      const { id, method, params } = JSON.parse(message);
      try {
        return { id, result: await call(method, params) };
      } catch (error) {
        return { id, error: String(error) };
      }
    });
    await page.addInitScript(() => {
      const view = window as unknown as Window & {
        infPost(
          message: string,
        ): Promise<{ id: number; result?: unknown; error?: string }>;
      };
      view.ReactNativeWebView = {
        postMessage(message) {
          void view
            .infPost(message)
            .then((response) => view.__infReply?.(response));
        },
      };
    });
    await page.goto(origin);
  }
  return { home, browser, page, errors, connect };
}
