import { join } from "node:path";
import { chromium } from "playwright-core";
import { newProfile, root } from "../../../apps/core/tests/harness";

/** Exercise the embedded Expo document and its message bridge without a server. */
export async function mobileHarness(publisher?: string) {
  const home = newProfile();
  if (publisher) await Bun.write(join(home, "publisher.pub"), publisher);
  const build = Bun.spawnSync(["bun", "apps/mobile/embed.ts"], {
    cwd: root,
    env: {
      ...process.env,
      INF_MOBILE_DIST: home,
      ...(publisher && { INF_VIEW_KEY_DIR: home }),
    },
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

// Serialize calls from the WebView and the native pairing flow.
export function nativeClient() {
  const worker = Bun.spawn(
    ["bun", join(import.meta.dir, "mobile-native.ts"), newProfile()],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const reader = worker.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let previous = Promise.resolve();
  async function exchange(request: string) {
    worker.stdin.write(`${request}\n`);
    await worker.stdin.flush();
    while (!buffer.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw Error("Native transport stopped");
      buffer += chunk.value;
    }
    const end = buffer.indexOf("\n");
    const result = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    return result;
  }
  return {
    worker,
    call(request: string) {
      const response = previous.then(() => exchange(request));
      previous = response.then(
        () => {},
        () => {},
      );
      return response;
    },
  };
}
