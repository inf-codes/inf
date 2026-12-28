import { expect } from "bun:test";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk";
import type { Page } from "playwright-core";

import composer from "../../../../plugins/chat-composer/locales/ru.json";
import list from "../../../../plugins/chat-list/locales/ru.json";
import workbench from "../../../../plugins/workbench/locales/ru.json";
export const folder = process.env.INF_CONTROL_PREVIEW_DIR;
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const text = (page: Page, value: string) =>
  page.getByText(value, { exact: true }).filter({ visible: true }).first();
export const composerBox = (page: Page) =>
  page.locator("[data-chat-composer] textarea");
export async function capture(page: Page, name: string) {
  if (!folder) return;
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.screenshot({
    path: join(folder, `${name}.png`),
    animations: "disabled",
  });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

export async function send(page: Page, prompt: string) {
  await composerBox(page).fill(prompt);
  await button(page, composer.send).click();
}

export async function selectChat(page: Page, title: string) {
  const sidebar = button(page, workbench.open);
  const chats = page.getByRole("region", { name: list.chats, exact: true });
  await sidebar.or(chats).filter({ visible: true }).first().waitFor();
  if (await sidebar.isVisible()) await sidebar.click();
  await chats.getByText(title, { exact: true }).click();
}

export type Device = "desktop" | "phone";
type Result = { Ok: Json } | { Err: string };
type Adapter = {
  receive?: (view: NetworkView) => void;
  listen: () => void;
  request: (target: string, action: Action) => Promise<Result>;
};

const root = join(import.meta.dir, "../../../..");
const desktop = "https://tauri.localhost";

export function pair(fixture: "default" | "graph" | "graph-live" = "default") {
  const child = Bun.spawn(
    [
      "cargo",
      "test",
      "--locked",
      "-q",
      "-p",
      "inf-codes-runtime",
      "--lib",
      fixture === "graph-live"
        ? "inf_control::tests::transport::graph_fixture::stream"
        : fixture === "graph"
          ? "inf_control::tests::transport::graph_fixture::owners"
          : "inf_control::tests::transport::browser_fixture",
      "--",
      "--ignored",
      "--nocapture",
    ],
    {
      cwd: root,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const stats = {
    desktop: 0,
    phone: 0,
    graph: { desktop: 0, phone: 0 },
    sends: 0,
    confirmations: 0,
    lookups: 0,
    lastLookup: undefined as Action | undefined,
    projects: [] as number[],
    stream: new Set<string>(),
  };
  const latest = new Map<Device, NetworkView>();
  const ready = Promise.withResolvers<boolean>();
  const post = new Map<Device, (view: NetworkView) => void>();
  const pending = new Map<number, (value: Result) => void>();
  let seq = 0;
  let closed = false;
  async function pump() {
    const lines = createInterface({ input: Readable.from(child.stdout) });
    for await (const line of lines) {
      const offset = line.indexOf("INF_TEST ");
      if (offset < 0) continue;
      const event = JSON.parse(line.slice(offset + 9));
      if (event.view) {
        latest.set(event.device, event.view);
        if (latest.size === 2) ready.resolve(true);
        if (event.device === "desktop") {
          const turns =
            event.view.nodes?.studio?.snapshot?.plugins.providers?.turns ?? {};
          for (const turn of Object.values(turns) as {
            status: string;
            text: string;
          }[]) {
            if (turn.status === "running" && turn.text)
              stats.stream.add(turn.text);
          }
        }
        post.get(event.device)?.(event.view);
      } else {
        pending.get(event.id)?.(event.result);
        pending.delete(event.id);
      }
    }
    for (const answer of pending.values()) answer({ Err: "offline" });
    pending.clear();
    ready.resolve(false);
    closed = true;
  }
  const done = pump();

  function request(device: Device, target: string, action: Action) {
    if (closed) throw Error("The runtime fixture has closed");
    if (action.plugin === "inf-control" && action.action === "graph")
      stats.graph[device]++;
    if (action.plugin === "providers" && action.action === "send")
      stats.sends++;
    if (action.plugin === "worktrees") {
      if (action.action === "confirm") stats.confirmations++;
      if (action.action === "result") {
        stats.lookups++;
        stats.lastLookup = action;
      }
    }
    if (action.plugin === "worktrees" && action.action === "status") {
      stats[device]++;
      stats.projects.push(
        (action.payload as { projects: string[] }).projects.length,
      );
    }
    const id = ++seq;
    return new Promise<Result>((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ id, device, target, action })}\n`);
      void child.stdin.flush();
    });
  }

  async function attach(
    page: Page,
    device: Device,
    language = "ru",
    beforeReply?: (target: string, action: Action) => Promise<void>,
  ) {
    const mobile = device === "phone";
    const html = (require("../../dist-mobile/page.js") as string)
      .replace(channelMarker, "control")
      .replace(localeMarker, language);
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (mobile && url.href === appOrigin)
        return route.fulfill({ contentType: "text/html", body: html });
      if (!mobile && url.origin === desktop)
        return route.fulfill({
          path: join(
            root,
            "apps/app-frontend/dist",
            url.pathname === "/" ? "index.html" : url.pathname,
          ),
        });
      return route.abort();
    });
    let publishing = Promise.resolve();
    await page.exposeFunction("listen", () => {
      const publish = (view: NetworkView) => {
        publishing = publishing.then(async () => {
          if (!closed && !page.isClosed())
            await page.evaluate(
              (raw) =>
                (window as unknown as Adapter).receive?.(JSON.parse(raw)),
              JSON.stringify(view),
            );
        });
      };
      post.set(device, publish);
      const current = latest.get(device);
      if (current) publish(current);
    });
    await page.exposeFunction(
      "request",
      async (target: string, action: Action) => {
        const result = await request(device, target, action);
        if (beforeReply) await beforeReply(target, action);
        return result;
      },
    );
    await page.addInitScript((mobile) => {
      const host = window as unknown as Adapter;
      if (mobile) {
        host.receive = (view) => window.__infReceive?.({ type: "view", view });
        window.ReactNativeWebView = {
          postMessage(raw) {
            const entry: PageMessage = JSON.parse(raw);
            if (entry.type === "ready") host.listen();
            if (entry.type === "dispatch")
              void host.request(entry.target, entry.action).then((result) => {
                window.__infReceive?.({
                  type: "response",
                  id: entry.id,
                  result,
                });
              });
          },
        };
        return;
      }
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          async invoke(
            command: string,
            args: {
              onUpdate: { onmessage(view: NetworkView): void };
              target: string;
              action: Action;
            },
          ) {
            if (command === "subscribe") {
              host.receive = (view) => args.onUpdate.onmessage(view);
              host.listen();
            }
            if (command === "dispatch") {
              const answer = await host.request(args.target, args.action);
              if ("Err" in answer) throw answer.Err;
              return answer.Ok;
            }
            return null;
          },
        },
      });
    }, mobile);
    // Compilation on a cold Rust target must not consume the page's UI timeout.
    if (!(await ready.promise))
      throw Error("The runtime fixture did not start");
    await page.goto(mobile ? appOrigin : desktop);
  }

  return {
    attach,
    request,
    latest,
    stats,
    async link(action: "hold" | "drop" | "resume") {
      const result = await request("desktop", "studio", {
        plugin: "test-link",
        action,
      });
      expect(result).toEqual({ Ok: action !== "drop" });
    },
    async git(action: "count" | "switch") {
      const result = await request("desktop", "studio", {
        plugin: "test-worktrees",
        action,
      });
      if ("Err" in result || typeof result.Ok !== "number")
        throw Error("No Git counter");
      return result.Ok;
    },
    async close() {
      post.clear();
      if (!closed) {
        child.stdin.write("close\n");
        await child.stdin.end();
      }
      await done;
      if ((await child.exited) !== 0) throw Error("Runtime fixture failed");
    },
  };
}
