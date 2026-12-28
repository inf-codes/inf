// Opt-in production-page benchmark. Run from the repository root, see README.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type Reply,
  readMessage,
  scriptFor,
} from "@inf.codes/mobile-bridge";
import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import { chromium, type Page } from "playwright-core";
import { type BrowserPreview, Client } from "../../app-mobile/src/session";

const rtt = Number(process.argv[2] ?? 100);
const rate = Number(process.argv[3] ?? 1_500_000);
const cycles = Number(process.argv[4] ?? 6);
assert(Number.isSafeInteger(rtt) && rtt >= 0);
assert(Number.isSafeInteger(rate) && rate > 0);
assert(Number.isSafeInteger(cycles) && cycles > 0);
const target = process.env.CARGO_TARGET_DIR || "target";
const child = Bun.spawn(
  [join(target, "debug/examples/browser_stream"), String(rtt), String(rate)],
  { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
);
const pending = new Map<number, (result: Reply) => void>();
let sequence = 0;
function send(
  op: string,
  action?: Action,
  grant?: string,
  site?: { url: string; offer: Json },
) {
  const id = ++sequence;
  const response = new Promise<Reply>((resolve) => pending.set(id, resolve));
  child.stdin.write(`${JSON.stringify({ id, op, action, grant, ...site })}\n`);
  void child.stdin.flush();
  return response;
}
async function rpc(op: string, action?: Action) {
  const reply = await send(op, action);
  if ("Err" in reply) throw Error(reply.Err);
  return reply.Ok;
}

let desktop: NetworkView | undefined;
let publish: ((view: NetworkView) => void) | undefined;
const views: Json[] = [];
let wake: (() => void) | undefined;
async function readDriver() {
  let buffer = "";
  for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end = buffer.indexOf("\n");
    while (end >= 0) {
      const {
        id,
        desktop: local,
        view,
        result,
      } = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (local) {
        desktop = local;
        publish?.(local);
      } else if (view) {
        views.push(view);
        wake?.();
      } else {
        pending.get(id)?.(result);
        pending.delete(id);
      }
      end = buffer.indexOf("\n");
    }
  }
  for (const resolve of pending.values()) resolve({ Err: "offline" });
}
const reader = readDriver();
const errors: string[] = [];
const client = new Client(
  {
    control: () => JSON.stringify({ Ok: 1 }),
    async exchange(raw) {
      const { op, action, target, grant, url, offer } = JSON.parse(raw);
      if (op === "next") {
        if (!views.length)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        return JSON.stringify({ Ok: views.shift() });
      }
      if (op !== "closeBrowser" && target !== "mac")
        throw Error("Unexpected peer");
      return JSON.stringify(
        await send(
          op,
          action,
          grant,
          op === "openLocalSite" ? { url, offer } : undefined,
        ),
      );
    },
  },
  () => errors.push("driver disconnected"),
);

type Paint = { at: number; taps: number; y: number; running: boolean };
declare global {
  interface Window {
    draws: Paint[];
    siteReady: boolean;
    socket: WebSocket;
    latency: Promise<{
      localPaint: number;
      http: number;
      ws: number;
      httpPaint: number;
      wsPaint: number;
    }>;
    bulk: Promise<{ size: number; elapsed: number }>;
    interrupted: Promise<boolean>;
    postToDriver(raw: string): void;
    sendDesktop(action: Action): Promise<Json>;
    desktopView?(view: NetworkView): void;
  }
}
function stats(data: number[]) {
  const sorted = data.slice().sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: data.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

let preview: BrowserPreview | null;
let previewUpdates = 0;
client.showBrowser = (value) => {
  previewUpdates++;
  preview = value;
};
const shots = process.env.BROWSER_SHOTS;
async function until(test: () => boolean) {
  const end = Date.now() + 10000;
  while (!test()) {
    if (Date.now() > end) throw Error("Timed out waiting for the local driver");
    await Bun.sleep(10);
  }
}

// All navigation, assets, redirects, streams and upgraded sockets originate
// from this disposable site. The proxy never sees a real workspace.
let inflight = 0,
  peak = 0,
  posts = 0,
  sockets = 0,
  starts = 0,
  foreignRequests = 0,
  submitted = 0;
const finishResponse = Promise.withResolvers<void>();
const fixture = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  development: false,
  async fetch(request, server) {
    const { pathname, search, origin } = new URL(request.url);
    if (search === "?foreign") foreignRequests++;
    const cookie = request.headers.get("cookie") ?? "";
    if (
      request.headers.has("x-inf-preview") ||
      cookie.includes("__inf_preview")
    )
      errors.push("credential crossed the tunnel");
    if (pathname === "/" || pathname === "/orders") {
      starts++;
      return new Response(
        Bun.file(join(import.meta.dir, "browser-stream.html")),
        {
          headers: { "Set-Cookie": "visit=ok; HttpOnly; Path=/" },
        },
      );
    }
    if (pathname === "/mark.svg")
      return new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><rect width="28" height="28" rx="8" fill="#205445"/><path d="M7 15l4 4L21 9" stroke="white" fill="none" stroke-width="3"/></svg>',
        { headers: { "Content-Type": "image/svg+xml" } },
      );
    if (pathname === "/style.css")
      return new Response("main { --ready: yes }", {
        headers: { "Content-Type": "text/css" },
      });
    if (pathname === "/site.js")
      return new Response("window.siteReady = true", {
        headers: { "Content-Type": "text/javascript" },
      });
    if (pathname === "/hmr") {
      if (request.headers.get("origin") !== origin || cookie !== "visit=ok")
        errors.push("incorrect WebSocket scope");
      if (
        server.upgrade(request, {
          headers: { "Sec-WebSocket-Protocol": "vite-hmr" },
        })
      )
        return;
      return new Response(null, { status: 400 });
    }
    if (pathname === "/hot.js")
      return new Response(
        'document.querySelector("h1").textContent = "Обновление применено"',
        {
          headers: { "Content-Type": "text/javascript" },
        },
      );
    if (pathname === "/api")
      return Response.json({ cookie: cookie === "visit=ok", query: search });
    if (pathname === "/commit") {
      if (request.method !== "POST" || (await request.text()) !== "save")
        errors.push("invalid mutation");
      submitted++;
      await finishResponse.promise;
      return Response.json({ saved: true });
    }
    if (pathname === "/asset") {
      peak = Math.max(peak, ++inflight);
      await Bun.sleep(40);
      inflight--;
      return new Response(new Uint8Array(48 * 1024).fill(42));
    }
    if (pathname === "/bulk")
      return new Response(new Uint8Array(2 * 1024 * 1024).fill(86));
    if (pathname === "/events") {
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode("data: first\n\n"));
            await Bun.sleep(500);
            controller.enqueue(new TextEncoder().encode("data: last\n\n"));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }
    if (pathname === "/next" && search === "?filter=active")
      return new Response('<a href="/">Назад</a>', {
        headers: { "Content-Type": "text/html;charset=utf-8" },
      });
    if (pathname === "/submit") {
      posts++;
      if (
        request.method !== "POST" ||
        request.headers.get("origin") !== origin ||
        new URLSearchParams(await request.text()).get("name") !== "Анна" ||
        cookie !== "visit=ok"
      )
        errors.push("invalid form or cookie");
      return Response.redirect(`${origin}/done`, 303);
    }
    if (pathname === "/done") return new Response("Готово");
    if (pathname === "/outside")
      return Response.redirect("http://other.invalid/", 302);
    return new Response(null, { status: 404 });
  },
  websocket: {
    open() {
      sockets++;
    },
    close() {
      sockets--;
    },
    message(socket, message) {
      if (message === "invalidate") {
        socket.send(JSON.stringify({ type: "update", path: "/hot.js?t=1" }));
      } else {
        socket.send(message);
      }
    },
  },
});

const browser = await chromium.launch({ channel: "chrome" });
const watch = (page: Page) => {
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
};
const capture = async (page: Page, name: string) => {
  if (!shots) return;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.screenshot({
    path: join(shots, `${name}.png`),
    animations: "disabled",
  });
};

async function owner() {
  const page = await browser.newPage({
    locale: "ru",
    viewport: { width: 1400, height: 900 },
  });
  watch(page);
  const origin = "https://tauri.localhost";
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    // Playwright's synthetic Tauri origin has no loopback network identity.
    // Fulfill only the fixture here. The phone uses real navigation below.
    if (url.origin === fixture.url.origin)
      return route.fulfill({
        response: await route.fetch({ maxRedirects: 0 }),
      });
    if (url.origin !== origin) return route.abort();
    return route.fulfill({
      path: join(
        import.meta.dir,
        "../dist",
        url.pathname === "/" ? "index.html" : url.pathname,
      ),
    });
  });
  await page.exposeBinding("sendDesktop", ({ frame }, action: Action) => {
    if (frame !== page.mainFrame() || action.plugin !== "browser")
      throw Error("Unexpected action");
    return rpc("desktop", action);
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            onUpdate: { onmessage(state: NetworkView): void };
            action: Action;
          },
        ) {
          if (command === "subscribe")
            window.desktopView = (view) => args.onUpdate.onmessage(view);
          if (command === "dispatch" && args.action.plugin === "browser")
            return window.sendDesktop(args.action);
        },
      },
    });
  });
  await page.goto(origin);
  await page.waitForFunction(() => !!window.desktopView);
  await until(() => !!desktop?.devices?.phone?.connectedAt);
  publish = (view) => {
    void page
      .evaluate(
        (v) => window.desktopView?.(JSON.parse(v)),
        JSON.stringify(view),
      )
      .catch(() => {});
  };
  if (desktop) publish(desktop);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Открыть браузер").click();
  await page.getByText("Открыто с телефона", { exact: true }).waitFor();
  await capture(page, "desktop-direct");
  return { page, button };
}

async function sendFromComputer({
  page,
  button,
}: Awaited<ReturnType<typeof owner>>) {
  await button("Отозвать доступ").waitFor({ state: "hidden" });
  await page.getByLabel("Адрес localhost").fill(fixture.url.href);
  await button("Открыть").click();
  await page
    .frameLocator("[data-browser] iframe")
    .locator("article")
    .first()
    .waitFor();
  await button("На телефон").click();
  await capture(page, "desktop-review");
  await button("Разрешить доступ").click();
  await button("Отозвать доступ").waitFor();
  await capture(page, "desktop");
  return () => button("Отозвать доступ").click();
}

async function workspace() {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    locale: "ru",
  });
  watch(page);
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "bench")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.exposeFunction("postToDriver", (raw: string) => {
    const message = readMessage(raw, appOrigin, "bench");
    if (message?.type === "ready") {
      client.subscribe((event) => {
        if (!page.isClosed())
          void page.evaluate(scriptFor(event)).catch(() => {});
      });
    }
    if (
      message?.type === "dispatch" ||
      message?.type === "openLocalSite" ||
      message?.type === "cancelLocalSite"
    )
      void client.dispatch(message);
  });
  await page.addInitScript(() => {
    window.ReactNativeWebView = {
      postMessage: (raw) => window.postToDriver(raw),
    };
  });
  client.start("synthetic");
  await page.goto(appOrigin);
  await page
    .getByRole("button", { name: "Открыть браузер", exact: true })
    .tap();
  return page;
}

async function open(page: Page, button: ReturnType<Page["getByRole"]>) {
  await button.waitFor();
  const start = Date.now();
  await button.tap();
  await until(() => !!preview);
  const launch = preview;
  if (!launch) throw Error("Missing browser authorization");
  const origin = new URL(launch.uri).origin;
  // Simulate only the native WebView's initial request. No bridge or
  // injected workspace scripts are installed in the site's document.
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (new URL(url).origin !== origin) return route.abort();
    return route.continue(
      url === launch.uri
        ? {
            headers: {
              ...route.request().headers(),
              "x-inf-preview": launch.key,
            },
          }
        : {},
    );
  });
  await page.goto(launch.uri);
  await page.waitForFunction(() => window.draws?.length && window.siteReady);
  const firstMs = (await page.evaluate(() => window.draws[0].at)) - start;
  assert.equal(
    await page.evaluate(
      () =>
        !!window.ReactNativeWebView ||
        !!window.__infReceive ||
        !document.images[0]?.naturalWidth ||
        getComputedStyle(document.querySelector("main") as HTMLElement)
          .getPropertyValue("--ready")
          .trim() !== "yes",
    ),
    false,
  );
  await socket(page);
  return firstMs;
}

async function socket(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://${location.host}/hmr`, "vite-hmr");
        window.socket = ws;
        ws.onopen = () => resolve();
        ws.onerror = () => reject(Error("WebSocket handshake failed"));
      }),
  );
}

// Exercise the real browser's Fetch Metadata, Origin and Referer behavior,
// including a second document that shares the preview's cookie store.
async function checkIsolation(page: Page) {
  const url = new URL("/api?foreign", page.url());
  const other = new URL(url);
  other.port = String(fixture.port);
  const outsider = await page.context().newPage();
  await outsider.route("**/*", (route) => {
    const request = route.request().url();
    if (request === other.href)
      return route.fulfill({
        contentType: "text/html",
        body: `<a href="${url.href}">Открыть</a>`,
      });
    return request === url.href ? route.continue() : route.abort();
  });
  await outsider.goto(other.href);
  const accessible = await outsider.evaluate(async (target) => {
    const read = fetch(target, { credentials: "include" }).then(
      (response) => response.ok,
      () => false,
    );
    const upgrade = new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(target.replace("http://", "ws://"), "vite-hmr");
      const timeout = setTimeout(
        () => reject(Error("Socket did not close")),
        5000,
      );
      ws.onopen = () => {
        clearTimeout(timeout);
        ws.close();
        resolve(true);
      };
      ws.onerror = () => {
        clearTimeout(timeout);
        resolve(false);
      };
    });
    return Promise.all([read, upgrade]);
  }, url.href);
  assert.deepEqual(accessible, [false, false]);
  const response = outsider.waitForResponse(url.href);
  await outsider.getByRole("link").click();
  assert.equal((await response).status(), 403);
  await outsider.close();
  assert.equal(foreignRequests, 0);
}

// Separate wire round trips (from the site's click handler) from touch to
// a changed DOM at the next animation frame. A paint is not a GPU fence.
async function probe(page: Page, index: number) {
  await page.evaluate((n) => {
    window.latency = new Promise((resolve, reject) => {
      const button = document.querySelector("#tap");
      if (!button) throw Error("Site not mounted");
      button.addEventListener(
        "click",
        async () => {
          const start = performance.now();
          // The fixture updates the tap counter in its own click handler.
          const local = new Promise<number>((done) =>
            requestAnimationFrame(() => done(Date.now())),
          );
          const paint = (selector: string, text: string) => {
            const label = document.querySelector(selector);
            if (!label) throw Error("Missing label");
            label.textContent = text;
            return new Promise<number>((done) =>
              requestAnimationFrame(() => done(Date.now())),
            );
          };
          const api = fetch(`/api?i=${n}`).then(async (r) => {
            const { cookie, query } = await r.json();
            if (!cookie || query !== `?i=${n}`)
              throw Error("Cookie or query lost");
            const http = Math.round(performance.now() - start);
            return { http, httpPaint: await paint("#tap", `HTTP · ${n}`) };
          });
          const event = new Promise<{ ws: number; wsPaint: number }>(
            (done, fail) => {
              const timer = setTimeout(
                () => fail(Error("WebSocket stalled")),
                10_000,
              );
              window.socket.onmessage = async (e) => {
                clearTimeout(timer);
                if (e.data !== `update:${n}`)
                  return fail(Error("Unexpected message"));
                const ws = Math.round(performance.now() - start);
                done({ ws, wsPaint: await paint("#motion", `WS · ${n}`) });
              };
              window.socket.send(`update:${n}`);
            },
          );
          Promise.all([api, event, local]).then(
            ([a, b, localPaint]) => resolve({ ...a, ...b, localPaint }),
            reject,
          );
        },
        { once: true },
      );
    });
  }, index);
  const tap = Date.now();
  await page.touchscreen.tap(90, 25);
  const result = await page.evaluate(() => window.latency);
  return {
    ...result,
    localPaint: result.localPaint - tap,
    httpPaint: result.httpPaint - tap,
    wsPaint: result.wsPaint - tap,
  };
}

function latencies(probes: Awaited<ReturnType<typeof probe>>[]) {
  return {
    tapLocalMs: stats(probes.map((p) => p.localPaint)),
    httpMs: stats(probes.map((p) => p.http)),
    wsMs: stats(probes.map((p) => p.ws)),
    tapHttpMs: stats(probes.map((p) => p.httpPaint)),
    tapWsMs: stats(probes.map((p) => p.wsPaint)),
  };
}

const surface = async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "ru",
  });
  const page = await context.newPage();
  watch(page);
  return page;
};

try {
  const app = await workspace();
  // The new-chat screen has no desktop share or prior local tab. A single
  // phone tap must produce a working isolated WebView, including its hash.
  const address = app.getByLabel("Адрес localhost");
  const go = app.getByRole("button", { name: "Открыть", exact: true });
  await app.locator("[data-browser] button[type=submit]:enabled").waitFor();
  await address.fill(`localhost:${fixture.port}/orders?x=1#item`);
  await capture(app, "phone-address");
  if (shots) {
    await app.setViewportSize({ width: 320, height: 568 });
    await capture(app, "phone-320");
    const original = await address.inputValue();
    await app.setViewportSize({ width: 320, height: 232 });
    await address.fill("https://example.test");
    await address.press("Enter");
    const alert = app.locator("[data-browser]").getByRole("alert");
    await alert.waitFor();
    await capture(app, "phone-invalid-320");
    await address.fill(original);
    await app.evaluate(() =>
      window.__infReceive?.({
        type: "bar",
        placement: {
          edge: "right",
          inset: 62,
          offset: 6,
          width: 50,
          top: 52,
          bottom: 10,
        },
      }),
    );
    await app.setViewportSize({ width: 562, height: 730 });
    await capture(app, "phone-side");
    await app.setViewportSize({ width: 562, height: 232 });
    await capture(app, "phone-keyboard");
    await address.fill("https://example.test");
    await address.press("Enter");
    await alert.waitFor();
    await capture(app, "phone-invalid");
    await address.fill(original);
    await rpc("reset");
    await app.getByText("Нет связи с компьютером", { exact: true }).waitFor();
    await capture(app, "phone-offline");
    await app
      .getByText("Нет связи с компьютером", { exact: true })
      .waitFor({ state: "hidden" });
    await app.evaluate(() =>
      window.__infReceive?.({ type: "bar", placement: { edge: "none" } }),
    );
    await app.setViewportSize({ width: 390, height: 844 });
  }
  const direct = await surface();
  const directMs = await open(direct, go);
  assert.equal(
    await direct.evaluate(
      () => location.pathname + location.search + location.hash,
    ),
    "/orders?x=1#item",
  );
  assert.equal(starts, 1);
  await capture(direct, "phone-direct");
  const computer = await owner();
  await probe(direct, 1);
  await rpc("reset");
  await until(() => !preview && sockets === 0);
  await direct.close();
  await address.fill(String(fixture.port));
  const again = await surface();
  await open(again, go);
  assert.equal(starts, 2);
  client.closeBrowser();
  await until(() => !preview && sockets === 0);
  await again.close();
  await address.fill("");
  const revoke = await sendFromComputer(computer);
  const button = app.getByRole("button", {
    name: "Открыть на телефоне",
    exact: true,
  });
  await button.waitFor();
  await capture(app, "phone-access");
  const page = await surface();
  const firstMs = await open(page, button);
  const opened = previewUpdates;
  await capture(page, "phone-site");
  await Bun.sleep(300);
  const idle = Number(await rpc("bytes"));
  await Bun.sleep(1000);
  const animationBytes = Number(await rpc("bytes")) - idle;
  const chat = await rpc("dispatch", {
    plugin: "chats",
    action: "create",
    payload: { title: "Local probe" },
  });
  if (!isObject(chat)) throw Error("Missing chat");
  const pings: number[] = [],
    chats: number[] = [],
    taps: number[] = [],
    scroll: number[] = [],
    tail: number[] = [];
  let active = true;
  const load = (async () => {
    let count = 0;
    while (active) {
      const request = async (action: Action, times: number[]) => {
        const now = Date.now();
        await rpc("dispatch", action);
        times.push(Date.now() - now);
      };
      await Promise.all([
        request({ plugin: "node", action: "ping" }, pings),
        request(
          {
            plugin: "chats",
            action: "send",
            payload: { id: chat.id, text: `Probe ${++count}` },
          },
          chats,
        ),
      ]);
      await Bun.sleep(250);
    }
  })();
  const before = Number(await rpc("bytes"));
  const from = Date.now();
  await page.mouse.move(160, 300);
  for (let i = 0; i < cycles; i++) {
    const clicked = Date.now();
    await page.touchscreen.tap(90, 25);
    await page.waitForFunction((n) => window.draws.at(-1)?.taps === n, i + 1);
    taps.push(
      (await page.evaluate(
        (n) => window.draws.find((p) => p.taps === n)?.at ?? 0,
        i + 1,
      )) - clicked,
    );
    const y = await page.evaluate(() => scrollY);
    const step = i % 2 ? -24 : 24;
    const target = y + step * 24;
    const begin = Date.now();
    let end = begin;
    for (let j = 0; j < 24; j++) {
      const gap = begin + j * 32 - Date.now();
      if (gap > 0) await Bun.sleep(gap);
      end = Date.now();
      await page.mouse.wheel(0, step);
    }
    await page.waitForFunction((n) => window.draws.at(-1)?.y === n, target);
    const positions = await page.evaluate(
      (t) => window.draws.filter((p) => p.at >= t),
      begin,
    );
    scroll.push((positions.find((p) => p.y !== y)?.at ?? 0) - begin);
    tail.push((positions.find((p) => p.y === target)?.at ?? 0) - end);
  }
  const untilMs = Date.now();
  const bytes = Number(await rpc("bytes")) - before;
  const draws = await page.evaluate(
    ([start, end]) => window.draws.filter((p) => p.at >= start && p.at <= end),
    [from, untilMs],
  );
  const stop = Date.now();
  await page.touchscreen.tap(310, 25);
  await page.waitForFunction(() => window.draws.at(-1)?.running === false);
  const settled = await page.evaluate(() => window.draws.at(-1)?.at ?? 0);
  const normal = [];
  for (let i = 0; i < cycles; i++) normal.push(await probe(page, i));
  const hotMs = await page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const start = performance.now();
        const timer = setTimeout(
          () => reject(Error("Hot update stalled")),
          10_000,
        );
        window.socket.onmessage = async (event) => {
          const message = JSON.parse(event.data);
          if (message.type !== "update" || message.path !== "/hot.js?t=1")
            return reject(Error("Unexpected hot update"));
          await import(message.path);
          clearTimeout(timer);
          requestAnimationFrame(() =>
            resolve(Math.round(performance.now() - start)),
          );
        };
        window.socket.send("invalidate");
      }),
  );
  await page.getByText("Обновление применено").waitFor();
  const assets = await page.evaluate(async () => {
    const start = performance.now();
    await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const data = await (await fetch(`/asset?part=${i}`)).arrayBuffer();
        if (data.byteLength !== 49152 || new Uint8Array(data)[49151] !== 42)
          throw Error("Bad asset");
      }),
    );
    return Math.round(performance.now() - start);
  });
  assert(peak > 1);
  const stream = await page.evaluate(async () => {
    const start = performance.now();
    const reader = (await fetch("/events")).body?.getReader();
    if (!reader) throw Error("Missing stream");
    const decoder = new TextDecoder();
    const first = decoder.decode((await reader.read()).value);
    const head = Math.round(performance.now() - start);
    const last = decoder.decode((await reader.read()).value);
    if (!first.includes("first") || !last.includes("last"))
      throw Error("Buffered stream");
    return { head, end: Math.round(performance.now() - start) };
  });
  const control = pings.splice(0),
    messages = chats.splice(0);
  await page.evaluate(() => {
    const start = performance.now();
    window.bulk = fetch("/bulk").then(async (r) => {
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (!bytes.every((n) => n === 86)) throw Error("Corrupt download");
      return {
        size: bytes.length,
        elapsed: Math.round(performance.now() - start),
      };
    });
  });
  let busy = true;
  const bulk = page
    .evaluate(() => window.bulk)
    .finally(() => {
      busy = false;
    });
  const traffic = [];
  for (let i = 0; busy && i < 100; i++) traffic.push(await probe(page, i));
  const { size, elapsed: bulkMs } = await bulk;
  assert.equal(size, 2 * 1024 * 1024);
  active = false;
  await load;
  const previewChanges = previewUpdates - opened;
  assert.equal(previewChanges, 0);
  await checkIsolation(page);
  assert.equal(
    await page.evaluate(() => fetch("/outside").then((r) => r.status)),
    403,
  );
  const navigationStart = Date.now();
  await page.getByText("Следующая страница").click();
  await page.getByText("Назад").waitFor();
  const nextMs = Date.now() - navigationStart;
  const repeatStart = Date.now();
  await page.getByText("Назад").click();
  await page.waitForFunction(() => window.siteReady);
  const repeatMs = Date.now() - repeatStart;
  await page.getByLabel("Имя").fill("Анна");
  await page.getByText("Отправить").click();
  await page.getByText("Готово").waitFor();
  assert.equal(posts, 1);
  await page.goto(new URL("/", page.url()).href);
  await socket(page);
  await page.getByLabel("Имя").fill("Черновик");
  await page.evaluate(() => window.scrollTo(0, 0));
  // The site applied this mutation, but its response has not yet left the
  // computer. Dropping the link must not replay it on a fresh connection.
  await page.evaluate(() => {
    window.interrupted = fetch("/commit", { method: "POST", body: "save" })
      .then((response) => !response.ok)
      .catch(() => true);
  });
  await until(() => submitted === 1);
  const reconnect = Date.now();
  await rpc("reset");
  await until(() => !!preview?.offline && sockets === 0);
  finishResponse.resolve();
  assert.equal(await page.evaluate(() => window.interrupted), true);
  assert.equal(
    await page.evaluate(() => fetch("/api").then((r) => r.status)),
    503,
  );
  await until(() => preview?.offline === false);
  assert.equal(await page.getByLabel("Имя").inputValue(), "Черновик");
  await socket(page);
  await probe(page, 1000);
  const reconnectMs = Date.now() - reconnect;
  assert.equal(posts, 1);
  assert.equal(submitted, 1);
  await revoke();
  await until(() => !preview && sockets === 0);
  await go.waitFor();
  assert.equal(await button.count(), 0);
  assert.equal(
    await page.evaluate(() =>
      fetch("/api").then(
        () => true,
        () => false,
      ),
    ),
    false,
  );
  console.log(
    JSON.stringify({
      rtt,
      rate,
      cycles,
      directMs,
      firstMs,
      nextMs,
      repeatMs,
      previewChanges,
      foreignRequests,
      reconnectMs,
      starts,
      posts,
      submitted,
      animationBytes,
      durationMs: untilMs - from,
      fps: +((1000 * draws.length) / (untilMs - from)).toFixed(2),
      gapMs: stats(draws.slice(1).map((p, i) => p.at - draws[i].at)),
      tapMs: stats(taps),
      scrollMs: stats(scroll),
      tailMs: stats(tail),
      stopMs: settled - stop,
      bytesPerSecond: Math.round((1000 * bytes) / (untilMs - from)),
      ...latencies(normal),
      hotMs,
      pingMs: stats(control),
      chatMs: stats(messages),
      assetMs: assets,
      peak,
      stream,
      bulkMs,
      busy: {
        ...latencies(traffic),
        pingMs: stats(pings),
        chatMs: stats(chats),
      },
      errors,
    }),
  );
  assert.deepEqual(errors, []);
} finally {
  client.stop();
  await browser.close();
  fixture.stop(true);
  child.stdin.end();
  await reader;
  await child.exited;
}
