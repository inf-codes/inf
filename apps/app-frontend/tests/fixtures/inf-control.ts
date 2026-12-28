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

export type Device = "desktop" | "phone";
type Result = { Ok: Json } | { Err: string };
type Adapter = {
  receive?: (view: NetworkView) => void;
  listen: () => void;
  request: (target: string, action: Action) => Promise<Result>;
};

const root = join(import.meta.dir, "../../../..");
const desktop = "https://tauri.localhost";

export function pair() {
  const child = Bun.spawn(
    [
      "cargo",
      "test",
      "--locked",
      "-q",
      "-p",
      "inf-codes-runtime",
      "--lib",
      "inf_control::tests::transport::browser_fixture",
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
  const latest = new Map<Device, NetworkView>();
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
        post.get(event.device)?.(event.view);
      } else {
        pending.get(event.id)?.(event.result);
        pending.delete(event.id);
      }
    }
    for (const answer of pending.values()) answer({ Err: "offline" });
    pending.clear();
    closed = true;
  }
  const done = pump();

  function request(device: Device, target: string, action: Action) {
    if (closed) throw Error("The runtime fixture has closed");
    const id = ++seq;
    return new Promise<Result>((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ id, device, target, action })}\n`);
      void child.stdin.flush();
    });
  }

  async function attach(page: Page, device: Device) {
    const mobile = device === "phone";
    const html = (require("../../dist-mobile/page.js") as string)
      .replace(channelMarker, "control")
      .replace(localeMarker, "ru");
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
    await page.exposeFunction("request", (target: string, action: Action) =>
      request(device, target, action),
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
    await page.goto(mobile ? appOrigin : desktop);
  }

  return {
    attach,
    request,
    latest,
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
