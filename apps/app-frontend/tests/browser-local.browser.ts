import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";

test("local tab loads a real app, selects React context without clicking, and shares only on request", async () => {
  const root = join(import.meta.dir, "../../..");
  const grab = Bun.spawnSync(
    [
      "bun",
      "build",
      "plugins/browser/grab.ts",
      "--format=iife",
      "--target=browser",
      "--minify",
      "--production",
    ],
    { cwd: root },
  );
  expect(grab.exitCode).toBe(0);
  const fixture = await Bun.build({
    entrypoints: ["./browser-fixture.tsx"],
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [
      {
        name: "fixture",
        setup(build) {
          build.onResolve({ filter: /browser-fixture.tsx$/ }, () => ({
            path: join(import.meta.dir, "browser-fixture.tsx"),
          }));
          build.onLoad({ filter: /browser-fixture.tsx$/ }, () => ({
            loader: "tsx",
            contents: `
        import React from "react";
        import {createRoot} from "react-dom/client";
        function BuyButton(){return <button onClick={()=>location.hash="clicked"}>Order now</button>}
        createRoot(document.querySelector("main")).render(<BuyButton/>);
      `,
          }));
        },
      },
    ],
  });
  const script = await fixture.outputs[0].text();
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "en",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const origin = "https://tauri.localhost";
    const local = "http://localhost:3000/";
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.href === local)
        return route.fulfill({
          contentType: "text/html",
          body: '<main></main><script src="/react.js"></script>',
        });
      if (url.href === `${local}react.js`)
        return route.fulfill({ contentType: "text/javascript", body: script });
      if (url.origin !== origin) return route.abort();
      return route.fulfill({
        path: join(
          import.meta.dir,
          "../dist",
          url.pathname === "/" ? "index.html" : url.pathname,
        ),
      });
    });
    await page.addInitScript({ content: grab.stdout.toString() });
    await page.addInitScript(() => {
      if (window.top !== window) return;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          async invoke(
            command: string,
            args: {
              onUpdate: { onmessage(view: unknown): void };
              action: { plugin: string; action: string; payload: unknown };
            },
          ) {
            if (command === "subscribe") {
              const publish = (browser: object, revision: number) =>
                args.onUpdate.onmessage({
                  local: "mac",
                  nodes: {
                    mac: {
                      online: true,
                      snapshot: {
                        revision,
                        plugins: {
                          browser,
                          chats: [],
                          projects: [],
                        },
                      },
                    },
                  },
                });
              publish({ id: null }, 1);
              window.addEventListener("test-phone-control", () =>
                publish({ id: "test", controller: "phone" }, 2),
              );
              window.addEventListener("test-desktop-control", () =>
                publish({ id: "test", controller: "computer" }, 3),
              );
            } else if (
              command === "dispatch" &&
              args.action.plugin === "browser"
            ) {
              if (args.action.action === "frame") throw "offline";
              document.body.dataset.request = JSON.stringify(args.action);
              return { id: "test" };
            }
          },
        },
      });
    });
    await page.goto(origin);
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await btn("Open browser").click();
    const address = page.getByLabel("Localhost address");
    await address.fill("https://example.org/");
    await btn("Go").click();
    expect(await page.locator("[data-browser] iframe").count()).toBe(0);
    await address.fill("3000");
    await btn("Go").click();
    const frame = page.frameLocator("[data-browser] iframe");
    const button = frame.getByRole("button", { name: "Order now" });
    await button.waitFor();
    expect(
      await page
        .locator("[data-browser] iframe")
        .evaluate((el) => el.clientWidth === el.parentElement?.clientWidth),
    ).toBe(true);
    await btn("Select with React Grab").click();
    await page.getByText("Click an element. Press Esc to cancel.").waitFor();
    await button.hover({ position: { x: 4, y: 4 } });
    await button.hover();
    await frame.locator("[data-react-grab-ignore]").waitFor();
    await button.click();
    const result = page.locator("[data-browser] pre");
    await result.waitFor();
    const snippet = await result.innerText();
    expect(snippet).toContain("Order now");
    expect(snippet).toContain("BuyButton");
    expect(await address.inputValue()).toBe(local);
    await btn("Copy context").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      snippet,
    );
    await button.click();
    await page.waitForFunction(() =>
      document
        .querySelector<HTMLInputElement>("[data-browser] input[inputmode=url]")
        ?.value.endsWith("#clicked"),
    );
    await button.evaluate((element) =>
      element.setAttribute("data-preserved", "yes"),
    );
    await btn("Collapse browser panel").click();
    await btn("Open browser").click();
    expect(await button.getAttribute("data-preserved")).toBe("yes");
    expect(await page.locator("body").getAttribute("data-request")).toBeNull();
    await btn("Send to phone").click();
    expect(
      JSON.parse(
        (await page.locator("body").getAttribute("data-request")) ?? "null",
      ),
    ).toEqual({
      plugin: "browser",
      action: "open",
      payload: { url: `${local}#clicked`, narrow: true },
    });
    await page.evaluate(() =>
      window.dispatchEvent(new Event("test-phone-control")),
    );
    await page.getByText("Controlled from phone").waitFor();
    await btn("Take over").click();
    const last = async () =>
      JSON.parse(
        (await page.locator("body").getAttribute("data-request")) ?? "null",
      );
    expect((await last()).payload).toEqual({
      id: "test",
      event: { type: "control", phone: false },
    });
    await page.evaluate(() =>
      window.dispatchEvent(new Event("test-desktop-control")),
    );
    await btn("Return to phone").click();
    expect((await last()).payload).toEqual({
      id: "test",
      event: { type: "control", phone: true },
    });
    await btn("Local tab").click();
    expect(await button.getAttribute("data-preserved")).toBe("yes");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
