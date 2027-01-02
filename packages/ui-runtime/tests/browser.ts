import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page, webkit } from "playwright-core";
import { newProfile, root, target } from "../../../apps/core/tests/harness";

export async function desktopHarness(engine: "chrome" | "webkit" = "chrome") {
  const home = newProfile();
  const client = join(home, "client");
  const build = Bun.spawnSync(
    ["bun", "--no-macros", "packages/ui-runtime/build.ts"],
    { cwd: root, env: { ...process.env, INF_VIEW_DIST: client } },
  );
  if (build.exitCode) throw Error(build.stderr.toString());
  const browserType = engine === "webkit" ? webkit : chromium;
  const browser = await browserType.launchPersistentContext(
    join(home, "browser"),
    {
      ...(engine === "chrome" && { channel: "chrome" }),
      headless: true,
      viewport: { width: 1200, height: 800 },
    },
  );
  const errors: string[] = [];
  async function connect(
    page: Page,
    call: (method: string, params: object) => Promise<unknown>,
  ) {
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(7500);
    await page.exposeFunction(
      "infBridge",
      async (cmd: string, args: { method: string; params: object }) => {
        if (cmd === "view_catalog") return [];
        if (cmd !== "call") throw Error("Unexpected native command");
        return call(args.method, args.params);
      },
    );
    await page.addInitScript(() => {
      const target = window as unknown as {
        __TAURI__: unknown;
        infBridge: unknown;
      };
      target.__TAURI__ = { core: { invoke: target.infBridge } };
    });
    await page.goto(pathToFileURL(join(client, "index.html")).href);
  }
  return { home, browser, errors, connect };
}

export function startRelay() {
  return Bun.spawn(
    [
      join(
        target,
        "debug",
        process.platform === "win32" ? "inf-relay.exe" : "inf-relay",
      ),
      "serve",
      "127.0.0.1:0",
    ],
    {
      stdout: "pipe",
      stderr: "inherit",
    },
  );
}
