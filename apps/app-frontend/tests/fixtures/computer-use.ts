import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk";
import { official } from "@inf.codes/plugins";
import type { Page } from "playwright-core";
import copy from "./automations.ru.json";

const dist = join(import.meta.dir, "../../dist");
export const hasDesktop = await Bun.file(join(dist, "index.html")).exists();
export const plugin = "computer-use";

export async function setup(page: Page, mobile: boolean, locale = "ru") {
  const origin = mobile ? appOrigin : "https://tauri.localhost";
  const html = (require("../../dist-mobile/page.js") as string)
    .replace(channelMarker, "use")
    .replace(localeMarker, locale);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (mobile && url.href === appOrigin)
      return route.fulfill({ contentType: "text/html", body: html });
    if (!mobile && url.origin === origin)
      return route.fulfill({
        path: join(dist, url.pathname === "/" ? "index.html" : url.pathname),
      });
    return route.abort();
  });
  const entry = official.find((p) => p.manifest.id === plugin);
  const storage = official.find((p) => p.manifest.id === "storage");
  if (!entry || !storage) throw Error("Missing built-in");
  await page.addInitScript(
    ({ mobile, locale, plugin, entry, storage, title }) => {
      localStorage.setItem("inf.codes.language", locale);
      let revision = 1;
      let enabled = true;
      let old = false;
      let fresh = false;
      let longChats = false;
      let online = true;
      let unknown = false;
      let failedStatus = "";
      let updates = 0;
      let agents = false;
      let proof = "user-reviewed";
      let hold = "";
      const held: (() => void)[] = [];
      let group = "a".repeat(64);
      let badFolder = false;
      const opens: unknown[] = [];
      let current: Json = null;
      let request = "click";
      let phase = "missing";
      let error = "";
      let session: Record<string, Json> | null = null;
      const calls: Json[] = [];
      const clock = Date.now();
      const tools = ["read", "click", "type", "key", "scroll", "screenshot"];
      let send: (view: NetworkView) => void = () => {};
      function publish() {
        revision++;
        const machine = (id: string): NetworkView["nodes"][string] => ({
          online: id !== "mac" || online,
          snapshot: {
            revision,
            plugins: {
              settings: { scope: group },
              devices: { computer: { name: "MacBook Pro", icon: "laptop" } },
              chats:
                longChats && id === "mac"
                  ? Array.from({ length: 2000 }, (_, i) => ({
                      id: `chat-${i}`,
                      title: i === 1000 || i === 1001 ? "Middle" : `Chat ${i}`,
                      updatedAt: clock - i,
                      messageCount: 0,
                    }))
                  : [
                      ...(fresh
                        ? [
                            {
                              id: "fresh",
                              title: "Computer Use",
                              updatedAt: clock + 1,
                              messageCount: 0,
                            },
                          ]
                        : []),
                      {
                        id: "sample",
                        title,
                        updatedAt: clock,
                        messageCount: 100,
                      },
                    ],
              providers: {
                items: [
                  {
                    id: "codex",
                    name: "Codex",
                    kind: "codex",
                    available: true,
                    enabled: true,
                    bridge: true,
                  },
                  {
                    id: "acp-test",
                    name: "ACP",
                    kind: "acp",
                    available: true,
                    enabled: true,
                    bridge: false,
                  },
                ],
                turns:
                  id === "mac"
                    ? {
                        ...(agents && {
                          sample: {
                            id: "current",
                            provider: "codex",
                            model: "test",
                            status: "running",
                            text: "Current message",
                            tools: [],
                            permissions: [],
                            usage: { input: 120, output: 1 },
                            subagents: Array.from({ length: 5 }, (_, i) => ({
                              id: `agent-${i}`,
                              name: `Agent ${i}`,
                              status: "running",
                              task: "Check the itinerary",
                            })),
                          },
                        }),
                        other: {
                          id: "background",
                          provider: "codex",
                          model: "test",
                          status: "running",
                          text: "x".repeat(updates),
                          usage: { input: 120, output: updates },
                        },
                      }
                    : {},
              },
              [plugin]: {
                owner: id,
                scope: `scope-${id}`,
                platform: "macos",
                arch: "aarch64",
                version: "0.87.0",
                phase: id === "mac" ? phase : "missing",
                installed:
                  id === "mac" &&
                  ["installed", "checking", "permissions", "ready"].includes(
                    phase,
                  ),
                progress: 42,
                tools,
                error: id === "mac" ? error : null,
                permissions:
                  phase === "permissions" || phase === "ready"
                    ? { accessibility: true, screen: phase === "ready" }
                    : {},
                session: id === "mac" ? session : null,
              },
              plugins: {
                storage: {
                  manifest: { ...storage.manifest },
                  required: false,
                  digest: null,
                  writer: "mac",
                  revision: 2,
                  status: "disabled",
                },
                [plugin]: {
                  manifest: { ...entry.manifest },
                  required: false,
                  digest: null,
                  writer: "mac",
                  revision: enabled ? 1 : 2,
                  status: enabled ? "enabled" : "disabled",
                },
              },
            },
          },
        });
        const nodes = { mac: machine("mac"), lab: machine("lab") };
        current = nodes.mac.snapshot?.plugins[plugin] ?? null;
        send({ local: mobile ? null : "mac", nodes });
      }
      window.addEventListener("fixture-state", (e) => {
        const state = (e as CustomEvent<string>).detail;
        if (state.startsWith("hold-")) {
          hold = state.slice(5);
          return;
        }
        if (state === "unavailable" || state === "timeout") {
          failedStatus = state;
          return;
        }
        if (state === "release") {
          held.shift()?.();
          return;
        }
        if (state === "background") updates++;
        else if (state === "agents") agents = true;
        else if (state === "offline") {
          online = false;
          proof += "-new";
        } else if (state === "online") online = true;
        else if (state === "old") old = true;
        else if (state === "longChats") longChats = true;
        else if (state === "disable") enabled = false;
        else if (state === "unknown") {
          unknown = true;
          return;
        } else if (state === "otherGroup") group = "b".repeat(64);
        else if (state === "firstGroup") group = "a".repeat(64);
        else if (state === "badFolder") badFolder = true;
        else if (
          ["approval", "typing", "incomplete"].includes(state) &&
          session
        ) {
          request = state;
          session.ticket = state === "approval" ? "one" : state;
        } else if (state === "failed") {
          phase = "failed";
          error = "checksum";
        } else {
          phase = state;
          error = "";
        }
        publish();
      });
      function run(target: string, action: Action): Json {
        if (action.plugin !== plugin) {
          if (action.action === "messages") {
            const before = (action.payload as { before?: number })?.before;
            const end = (before ?? 101) - 1;
            const first = Math.max(1, end - 19);
            const messages = Array.from(
              { length: end - first + 1 },
              (_, index) => {
                const id = first + index;
                return {
                  id,
                  createdAt: clock + id,
                  role: id % 2 ? "user" : "assistant",
                  turnId: String(Math.ceil(id / 2)),
                  text: `Synthetic message ${id}`,
                };
              },
            );
            return { messages, hasMore: first > 1 };
          }
          return null;
        }
        const payload = action.payload as Record<string, Json>;
        if (
          payload.owner !== target ||
          payload.scope !== `scope-${target}` ||
          !enabled
        )
          throw Error("Invalid owner");
        calls.push({ target, action: action.action, payload });
        document.body.dataset.computerCalls = JSON.stringify(calls);
        if (unknown) {
          unknown = false;
          if (current && typeof current === "object") {
            if (action.action === "install")
              current = { ...current, phase: "downloading" };
            else if (action.action === "pause" && session)
              current = {
                ...current,
                session: { ...session, status: "paused" },
              };
          }
          throw Error("outcome_unknown");
        }
        switch (action.action) {
          case "status":
            if (failedStatus) {
              const error = failedStatus;
              failedStatus = "";
              throw Error(error);
            }
            return current;
          case "route":
            return { catalog: old && payload.chatId === "sample" ? [] : null };
          case "new-chat":
            fresh = true;
            publish();
            return { id: "fresh" };
          case "install":
            phase = "downloading";
            error = "";
            break;
          case "check":
            phase = "checking";
            break;
          case "windows":
            return [{ id: "window-1", label: "Calculator" }];
          case "extension":
            return {
              folder: badFolder
                ? "/invalid/extension"
                : "computer-use/extension-0123456789ab",
              prepared: "c".repeat(32),
            };
          case "connect":
            session = {
              id: "access",
              chatId: payload.chatId,
              provider: payload.provider,
              tools: payload.tools,
              route: payload.route,
              mode: payload.mode,
              status: payload.mode === "tab" ? "pairing" : "connected",
              expiresAt: clock + 900_000,
            };
            if (payload.mode === "tab") {
              publish();
              return { id: "access", code: "synthetic-code" };
            }
            break;
          case "review":
            return {
              id: "access",
              target: "Calculator · Standard (#42)",
              ticket: session?.ticket ?? null,
              proof: session?.ticket ? proof : null,
              tool: request === "approval" ? "click" : "type",
              label: request === "approval" ? "7" : "Note",
              parameter: request === "typing" ? "abcdef ".repeat(70) : "",
            };
          case "pause":
            if (session) {
              session.status = "paused";
              session.ticket = null;
            }
            break;
          case "resume":
            if (session) session.status = "connected";
            break;
          case "decide":
            if (payload.allow && payload.proof !== proof)
              throw Error("Missing review");
            if (session) session.ticket = null;
            break;
          case "disconnect":
            session = null;
            break;
        }
        publish();
        return true;
      }
      async function dispatch(target: string, action: Action) {
        try {
          return run(target, action);
        } finally {
          if (action.plugin === plugin && action.action === hold) {
            hold = "";
            await new Promise<void>((resolve) => {
              held.push(resolve);
              document.body.dataset.held = String(held.length);
            });
            document.body.dataset.held = String(held.length);
          }
        }
      }
      if (mobile) {
        send = (view) => window.__infReceive?.({ type: "view", view });
        window.ReactNativeWebView = {
          async postMessage(raw) {
            const m: PageMessage = JSON.parse(raw);
            if (m.type === "ready") publish();
            if (m.type !== "dispatch") return;
            try {
              const Ok = await dispatch(m.target, m.action);
              window.__infReceive?.({
                type: "response",
                id: m.id,
                result: { Ok },
              });
            } catch (e) {
              window.__infReceive?.({
                type: "response",
                id: m.id,
                result: { Err: (e as Error).message },
              });
            }
          },
        };
      } else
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
                send = (view) => args.onUpdate.onmessage(view);
                publish();
              }
              if (command === "dispatch")
                return dispatch(args.target, args.action);
              if (command === "open_computer_use_extension") {
                opens.push(args);
                document.body.dataset.folderCalls = JSON.stringify(opens);
                if (opens.length === 1) throw Error("unavailable");
              }
              return null;
            },
          },
        });
    },
    {
      mobile,
      locale,
      plugin,
      entry,
      storage,
      title: locale === "ru" ? copy.chat : "Release check",
    },
  );
  await page.goto(origin);
  await page.evaluate(() => {
    location.hash = "/settings/computer-use/access";
  });
  await page
    .locator("main:visible h2")
    .filter({ hasText: "Computer Use" })
    .waitFor({ state: "attached" });
}

export function change(page: Page, detail: string) {
  return page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent("fixture-state", { detail })),
    detail,
  );
}

export function calls(page: Page) {
  return page.evaluate(
    () =>
      JSON.parse(document.body.dataset.computerCalls ?? "[]") as {
        target: string;
        action: string;
        payload: Record<string, Json>;
      }[],
  );
}
