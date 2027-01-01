import { afterAll, beforeAll, expect, test } from "bun:test";
import { phosphorLicense } from "@inf.codes/ui/lib/icon-license";
import { type Browser, chromium } from "playwright-core";

const web = process.env.WEB_URL ?? "http://127.0.0.1:3100";
const docs = process.env.DOCS_URL ?? "http://127.0.0.1:3101";
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "chrome", timeout: 30000 });
}, 35000);
afterAll(async () => {
  await browser?.close();
}, 15000);

test("the public site distributes the icon notices", async () => {
  const response = await fetch(new URL("/icon-licenses.txt", web));
  expect(response.status).toBe(200);
  const notices = await response.text();
  expect(notices).toContain(phosphorLicense);
  expect(notices).toContain("Copyright (c) 2022 WorkOS");
  expect(notices).toContain("Copyright (c) 2026 Michael Yong");
});

test("the panorama stays centered without cropping or enlarging up to 5K", async () => {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  try {
    await page.goto(web);
    const art = page.locator("img.panorama");
    const { naturalWidth, naturalHeight } = await art.evaluate(
      async (img: HTMLImageElement) => {
        await img.decode();
        return {
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        };
      },
    );
    for (const width of [390, 1440, 1920, 2560, 3839, 5120]) {
      await page.setViewportSize({ width, height: 1050 });
      const box = await art.evaluate((img) => {
        const { x, width, height } = img.getBoundingClientRect();
        return { x, width, height };
      });
      const expected = Math.min(width, naturalWidth);
      expect(box.width).toBe(expected);
      expect(box.x).toBeCloseTo((width - expected) / 2, 1);
      expect(box.height).toBeCloseTo(
        (expected * naturalHeight) / naturalWidth,
        1,
      );
    }
  } finally {
    await page.close();
  }
}, 25000);

test("the client mascot follows the pointer, smiles and respects reduced motion", async () => {
  const page = await browser.newPage({ reducedMotion: "no-preference" });
  try {
    page.setDefaultTimeout(7500);
    await page.goto(web, { waitUntil: "networkidle" });
    const mascot = page.locator('header [data-mascot="idle"]');
    const gaze = mascot.locator(".inf-gaze");
    const eyes = mascot.locator(".inf-eyes");
    const smile = mascot.locator(".inf-smile");
    expect(
      await eyes.evaluate((el) => el.getAnimations().length),
    ).toBeGreaterThan(0);

    await page.mouse.move(900, 250);
    await page.waitForFunction(() => {
      const el = document.querySelector("header .inf-gaze");
      return el && new DOMMatrix(getComputedStyle(el).transform).m41 > 0;
    });
    await mascot.hover();
    expect(await smile.isVisible()).toBe(true);
    expect(await eyes.isVisible()).toBe(false);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await eyes.waitFor();
    expect(await smile.isVisible()).toBe(false);
    expect(await gaze.evaluate((el) => getComputedStyle(el).transform)).toBe(
      "none",
    );
    expect(
      await mascot.evaluate((el) => el.getAnimations({ subtree: true }).length),
    ).toBe(0);
  } finally {
    await page.close();
  }
}, 25000);

for (const lang of ["ru", "en"] as const) {
  const prefix = lang === "en" ? "/en" : "";
  const home = prefix || "/";
  const other = lang === "en" ? "/" : "/en";
  const guides = ["chats", "terminal", "mobile"];

  test(`landing in ${lang} links to matching guides and enlarges both previews`, async () => {
    const mobile = lang === "ru";
    const page = await browser.newPage({
      viewport: mobile
        ? { width: 320, height: 700 }
        : { width: 1360, height: 870 },
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: mobile ? "dark" : "light",
      reducedMotion: "reduce",
    });
    try {
      page.setDefaultTimeout(7500);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("response", (r) => {
        if (!r.ok() && r.status() >= 400) errors.push(r.url());
      });
      await page.goto(new URL(home, web).href, { waitUntil: "networkidle" });
      expect(await page.locator("html").getAttribute("lang")).toBe(lang);
      expect(
        await page.evaluate(
          () => getComputedStyle(document.documentElement).colorScheme,
        ),
      ).toBe("dark");
      const brands = page.getByRole("link", { name: "inf.codes", exact: true });
      expect(
        await brands
          .locator('[data-mascot="idle"][aria-hidden="true"]')
          .count(),
      ).toBe(2);
      expect(
        await page
          .locator('link[rel="canonical"]')
          .evaluate((link: HTMLLinkElement) => link.href),
      ).toBe(`https://inf.codes${home}`);
      const start = page.locator(".start");
      expect(await start.getAttribute("href")).toBe("#downloads");
      await start.focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(new URL(`${home}#downloads`, web).href);
      const downloads = page.getByRole("region", {
        name: lang === "en" ? "Download" : "Скачать",
      });
      await downloads.waitFor();
      await page.keyboard.press("Tab");
      expect(await page.locator(":focus").getAttribute("href")).toBe(
        `https://docs.inf.codes${prefix}/mobile`,
      );
      for (const platform of ["macOS", "Windows", "Linux", "Android"]) {
        await page.keyboard.press("Tab");
        const link = downloads.getByRole("link", {
          name: new RegExp(platform),
        });
        expect(await link.getAttribute("href")).toBe(
          `/download/${platform.toLowerCase()}`,
        );
        expect(await link.evaluate((el) => el.matches(":focus-visible"))).toBe(
          true,
        );
        const box = await link.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press("Tab");
      const beta = downloads.getByRole("link", { name: /iOS.*TestFlight/ });
      expect(await beta.getAttribute("href")).toBe(
        "https://testflight.apple.com/join/Cdt2XC8z",
      );
      expect(await beta.evaluate((el) => el.matches(":focus-visible"))).toBe(
        true,
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(await page.evaluate(() => window.innerWidth));
      const previews = new Set<string>();
      for (const [index, guide] of guides.entries()) {
        const button = page.locator("button[aria-pressed]").nth(index);
        await button.click();
        expect(await button.getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator(".feature-copy a").getAttribute("href")).toBe(
          `https://docs.inf.codes${prefix}/${guide}`,
        );
        for (const open of await page.locator("#screens button").all()) {
          const image = open.locator("img");
          await image.evaluate((img: HTMLImageElement) => img.decode());
          const src = await image.getAttribute("src");
          expect(src).toBeTruthy();
          if (src) previews.add(src);
          await open.click();
          const viewer = page.getByRole("dialog");
          await viewer.waitFor();
          expect(await viewer.locator("img").getAttribute("src")).toBe(src);
          if (mobile) await viewer.getByRole("button").click();
          else await page.keyboard.press("Escape");
          await viewer.waitFor({ state: "hidden" });
          expect(
            await open.evaluate((el) => el === document.activeElement),
          ).toBe(true);
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      }
      expect(previews.size).toBe(guides.length * 2);
      await page.locator("summary").first().click();
      expect(
        await page.locator("details[open] a").first().getAttribute("href"),
      ).toBe(`https://docs.inf.codes${home}`);
      await page.locator("a[hreflang]").click();
      await page.waitForURL(new URL(other, web).href);
      expect(await page.locator("html").getAttribute("lang")).not.toBe(lang);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 35000);

  test(`plugin catalog in ${lang} filters published plugins and links to their sources`, async () => {
    const mobile = lang === "ru";
    const page = await browser.newPage({
      viewport: { width: mobile ? 320 : 1360, height: 800 },
      reducedMotion: "reduce",
    });
    try {
      page.setDefaultTimeout(7500);
      const path = `${prefix}/plugins`;
      await page.goto(new URL(home, web).href);
      await page.locator(`nav a[href="${path}"]`).click();
      await page.waitForURL(new URL(path, web).href, {
        waitUntil: "networkidle",
      });
      expect(await page.locator("h1").textContent()).toBe(
        lang === "ru" ? "Плагины" : "Plugins",
      );
      expect(
        await page.locator("nav a[aria-current]").getAttribute("href"),
      ).toBe(path);
      expect(await page.locator("header .brand").getAttribute("href")).toBe(
        home,
      );
      await page
        .locator(`main a[href="https://docs.inf.codes${path}"]`)
        .waitFor();
      const cards = page.locator("#plugin-results li");
      const total = await cards.count();
      expect(total).toBeGreaterThan(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);

      if (mobile) await page.getByRole("combobox").selectOption("Agents");
      else await page.getByRole("button", { name: /^Agents/ }).click();
      expect(await cards.count()).toBeLessThan(total);
      expect(await cards.locator("h2").allTextContents()).toContain("Codex");
      await page.keyboard.press("Control+k");
      const search = page.getByRole("searchbox");
      expect(await search.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      await search.fill("  CODEX  inf.provider  ");
      expect(await cards.count()).toBe(1);
      expect(await cards.locator("a").getAttribute("href")).toBe(
        "https://github.com/inf-codes/inf/tree/main/plugins/provider-codex",
      );
      await search.fill("inf.github");
      expect(await cards.count()).toBe(0);
      await page
        .getByRole("button", {
          name: lang === "ru" ? "Сбросить фильтры" : "Clear filters",
        })
        .click();
      expect(await cards.count()).toBe(total);
      expect(await search.inputValue()).toBe("");
      await page.locator("a[hreflang]").click();
      await page.waitForURL(
        new URL(lang === "en" ? "/plugins" : "/en/plugins", web).href,
      );
      expect(await page.locator("html").getAttribute("lang")).not.toBe(lang);
    } finally {
      await page.close();
    }
  }, 25000);

  test(`privacy in ${lang} opens without scripts and switches to the corresponding translation`, async () => {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      viewport: { width: 320, height: 720 },
    });
    try {
      page.setDefaultTimeout(7500);
      await page.goto(new URL(home, web).href);
      const path = `${prefix}/privacy`;
      await page.locator(`footer a[href="${path}"]`).click();
      await page.waitForURL(new URL(path, web).href);
      expect(await page.locator("html").getAttribute("lang")).toBe(lang);
      expect(await page.locator("article h1").textContent()).toBe(
        lang === "en" ? "Privacy policy" : "Политика конфиденциальности",
      );
      expect(await page.locator("article").textContent()).toContain(
        "TestFlight",
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(320);
      expect(await page.locator("header .brand").getAttribute("href")).toBe(
        home,
      );
      await page.locator("a[hreflang]").click();
      await page.waitForURL(
        new URL(lang === "en" ? "/privacy" : "/en/privacy", web).href,
      );
      expect(await page.locator("html").getAttribute("lang")).not.toBe(lang);
    } finally {
      await page.close();
    }
  }, 25000);

  test(`docs in ${lang} connect all four lessons, downloads, API entries and guides`, async () => {
    const page = await browser.newPage({
      viewport: { width: lang === "ru" ? 320 : 1360, height: 800 },
      colorScheme: lang === "ru" ? "dark" : "light",
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      page.setDefaultTimeout(9000);
      const route = (path: string) => new URL(`${prefix}${path}`, docs).href;
      await page.goto(new URL(home, docs).href, { waitUntil: "networkidle" });
      const lessons = [
        "/quickstart",
        "/tutorial/save",
        "/tutorial/edit",
        "/tutorial/share",
      ];
      const list = page.locator("article .tutorial-index li a");
      expect(
        await list.evaluateAll((links) =>
          links.map((a) => a.getAttribute("href")),
        ),
      ).toEqual(lessons.map((slug) => prefix + slug));
      await list.first().click();
      await page.waitForURL(route("/quickstart"));
      const label = page.locator("article .step-label");
      const next = page.locator('article .step-links a[rel="next"]');
      expect(await label.textContent()).toContain(
        lang === "ru" ? "Шаг 1 из 4" : "Step 1 of 4",
      );
      const link = page.locator('article a[href="/starter.zip"]');
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        link.click(),
      ]);
      expect(download.suggestedFilename()).toBe("scratchpad.zip");
      expect(await download.failure()).toBeNull();
      for (const [i, path] of lessons.entries()) {
        if (i > 0) {
          await next.click();
          await page.waitForURL(route(path));
        }
        expect(await label.textContent()).toContain(
          lang === "ru" ? `Шаг ${i + 1} из 4` : `Step ${i + 1} of 4`,
        );
        expect(await page.locator("article").textContent()).toContain(
          i < 2 ? "Hello" : "Reset draft",
        );
        if (i === 1) {
          const trace = page.locator(".request-steps button");
          for (let index = 0; index < 4; index++) {
            await trace.nth(index).click();
            expect(await trace.nth(index).getAttribute("aria-pressed")).toBe(
              "true",
            );
          }
          expect(
            await page.locator(".request-detail code").textContent(),
          ).toContain('"revision": 1');
          await page.locator("#source summary").click();
          expect(await page.locator("#source pre").count()).toBe(4);
        }
      }
      expect(await next.count()).toBe(0);
      await page
        .locator('article a[href$="/release/distribution#folder"]')
        .click();
      await page.waitForURL(route("/release/distribution#folder"));
      await page.locator("article #folder").waitFor();
      expect(await page.locator("article").textContent()).toContain(
        "scratchpad-1.0.1",
      );
      await page.goto(route("/tutorial/save"));
      await page
        .locator('article a[href$="/reference#ctx.values.set"]')
        .click();
      const method = page.locator('details[id="ctx.values.set"][open]');
      await method.waitFor();
      expect(await method.textContent()).toContain("expectedRevision");
      const reference = page.locator("article");
      const field = reference.getByRole("searchbox");
      await field.fill(lang === "ru" ? "список чатов" : "List chats");
      expect(await reference.locator("details").count()).toBe(1);
      expect(
        await reference.locator("details").first().getAttribute("id"),
      ).toBe("ctx.chats.list");
      await field.fill("ctx.values.set");
      if (!(await method.count()))
        await reference.locator('details[id="ctx.values.set"] summary').click();
      await reference.getByRole("combobox").last().selectOption("folder");
      expect(await reference.locator("details").count()).toBe(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await method.locator('a[href$="/server/storage#values"]').click();
      await page.waitForURL(
        new URL(`${prefix}/server/storage#values`, docs).href,
      );
      await page.locator("article #values").waitFor();
      const [notes] = await Promise.all([
        page.waitForEvent("download"),
        page.locator('article a[href="/examples/notes.zip"]').click(),
      ]);
      expect(notes.suggestedFilename()).toBe("notes.zip");
      expect(await notes.failure()).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45000);

  test(`docs in ${lang} keep the SDK and app sidebars separate and search exact API names`, async () => {
    const mobile = lang === "ru";
    const page = await browser.newPage({
      viewport: { width: mobile ? 375 : 1360, height: 840 },
      reducedMotion: "reduce",
    });
    try {
      page.setDefaultTimeout(9000);
      await page.goto(new URL(home, docs).href, { waitUntil: "networkidle" });
      const areas = page.locator(".doc-areas:visible");
      const drawer = async () => {
        if (mobile && !(await areas.count()))
          await page.locator("#nd-subnav button").last().click();
        await areas.waitFor();
      };
      await drawer();
      expect(await areas.locator("[aria-current]").getAttribute("href")).toBe(
        home,
      );
      await areas.locator(`a[href="${prefix}/agents"]`).click();
      await page.waitForURL(new URL(`${prefix}/agents`, docs).href);
      await page.locator("article h1").waitFor();
      await drawer();
      expect(await areas.locator("[aria-current]").getAttribute("href")).toBe(
        `${prefix}/agents`,
      );
      expect(
        await page.locator(`aside a[href="${prefix}/quickstart"]`).count(),
      ).toBe(0);
      await areas.locator(`a[href="${home}"]`).click();
      await page.waitForURL(new URL(home, docs).href);
      await page.locator(".tutorial-index").waitFor();
      const lookup = async (name: string) => {
        await page.keyboard.press("Control+k");
        const dialog = page
          .getByRole("dialog")
          .filter({ has: page.getByRole("combobox") });
        await dialog.getByRole("combobox").fill(name);
        await dialog
          .getByRole("option")
          .filter({ hasText: name })
          .first()
          .click();
        await page.waitForURL(
          new URL(`${prefix}/reference#${name}`, docs).href,
        );
        await page.locator(`details[id="${name}"][open] pre`).waitFor();
      };
      await lookup("ctx.values.set");
      await page
        .locator("article")
        .getByRole("searchbox")
        .fill("ctx.values.get");
      await lookup("ctx.files.read");
    } finally {
      await page.close();
    }
  }, 35000);

  test(`docs in ${lang} link back to the site and search opens a local article`, async () => {
    const page = await browser.newPage({ locale: lang });
    try {
      page.setDefaultTimeout(9000);
      await page.goto(new URL(home, docs).href, { waitUntil: "networkidle" });
      expect(await page.locator("html").getAttribute("lang")).toBe(lang);
      await page
        .locator(`a[href="https://inf.codes${home}"]`)
        .first()
        .waitFor();
      await page
        .locator(`article a[href="https://inf.codes${home}#downloads"]`)
        .waitFor();
      await page.keyboard.press("Control+k");
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox").fill("Codex");
      const option = dialog
        .getByRole("option")
        .filter({ hasText: "Codex" })
        .first();
      await option.click();
      await page.waitForURL(
        (url) => url.pathname !== home && url.origin === new URL(docs).origin,
      );
      expect(new URL(page.url()).pathname.startsWith("/en/")).toBe(
        lang === "en",
      );
      await page.locator("article h1").waitFor();
    } finally {
      await page.close();
    }
  }, 25000);
}

for (const [base, origin] of [
  [web, "https://inf.codes"],
  [docs, "https://docs.inf.codes"],
]) {
  test(`every page in ${origin} sitemap renders with the right canonical URL`, async () => {
    const sitemap = await fetch(new URL("/sitemap.xml", base));
    expect(sitemap.status).toBe(200);
    const urls = Array.from(
      (await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g),
      (match) => new URL(match[1]),
    );
    const paths = urls.map((url) => url.pathname);
    expect(paths).toContain("/");
    expect(paths).toContain("/en");
    if (base === web) {
      expect(paths).toContain("/plugins");
      expect(paths).toContain("/en/plugins");
      expect(paths).toContain("/privacy");
      expect(paths).toContain("/en/privacy");
      const invalid = await fetch(new URL("/download/unknown", base));
      expect(invalid.status).toBe(404);
    }
    if (base === docs) {
      for (const topic of [
        "agents",
        "chats",
        "mobile",
        "plugins",
        "settings",
        "terminal",
        "quickstart",
        "tutorial/save",
        "tutorial/edit",
        "tutorial/share",
        "reference",
        "server/storage",
        "ui/slots",
        "ai/providers",
        "release/distribution",
      ]) {
        expect(paths).toContain(`/${topic}`);
        expect(paths).toContain(`/en/${topic}`);
      }
    }
    for (const url of urls) {
      expect(url.origin).toBe(origin);
      const response = await fetch(new URL(url.pathname, base), {
        redirect: "manual",
      });
      expect(response.status).toBe(200);
      const links: string[] = [];
      await new HTMLRewriter()
        .on('link[rel="canonical"]', {
          element(link) {
            const href = link.getAttribute("href");
            if (href) links.push(new URL(href).href);
          },
        })
        .transform(response)
        .text();
      expect(links).toEqual([url.href]);
    }
    const missing = await fetch(new URL("/missing-page", base));
    expect(missing.status).toBe(404);
  }, 30000);
}
