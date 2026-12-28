import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk";
import type { Page } from "playwright-core";
import workbench from "../../../../plugins/workbench/locales/ru.json";

const dist = join(import.meta.dir, "../../dist");
export const hasDesktop = await Bun.file(join(dist, "index.html")).exists();
export const reply = "Make the second draft shorter.";

type Feed = {
  status?: string;
  output?: string;
  permissionModes?: string[];
  context?: { used: number; limit?: number };
  turn?: string;
  savedTurn?: string;
  scope?: string;
  node?: string;
  legacy?: boolean;
  peers?: string[];
  peerOffline?: boolean;
  review?: boolean;
  modelCount?: number;
  catalog?: { id: string; name: string }[] | "error" | null;
  result?: string;
  hold?: boolean;
  holdModels?: boolean;
  holdSettings?: boolean;
  generating?: boolean;
  unknown?: boolean;
  revision?: number;
  change?: number;
  changedGeneration?: string;
  permission?: boolean;
  question?: boolean;
  active?: boolean;
  pause?: "host" | "global" | null;
  online?: boolean;
  secret?: boolean;
  enabled?: boolean;
};

export async function predictions(
  page: Page,
  mobile: boolean,
  enabled = true,
  transcript = "Two draft invitations.",
) {
  const origin = mobile ? appOrigin : "https://tauri.localhost";
  const html = (require("../../dist-mobile/page.js") as string)
    .replace(channelMarker, "predictions")
    .replace(localeMarker, "ru");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4500);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!mobile && url.href === "http://localhost:3000/")
      return route.fulfill({
        contentType: "text/html",
        body: "<button>Local preview</button>",
      });
    if (mobile && url.href === appOrigin)
      return route.fulfill({ contentType: "text/html", body: html });
    if (!mobile && url.origin === origin)
      return route.fulfill({
        path: join(dist, url.pathname === "/" ? "index.html" : url.pathname),
      });
    return route.abort();
  });

  await page.addInitScript(
    ({ mobile, enabled, reply, transcript }) => {
      if (window !== window.top) return;
      localStorage.setItem("inf.codes.language", "ru");
      localStorage.setItem("inf.codes.voice", "codex");
      let publishTo: (view: NetworkView) => void = () => {};
      const calls: Action[] = [];
      const key = "composer-predictions";
      const now = Date.now();
      const model = {
        id: "demo",
        name: "Demo",
        default: true,
        efforts: [],
        serviceTiers: [],
      };
      const agent = {
        id: "codex",
        name: "Codex",
        kind: "codex",
        enabled: true,
        available: true,
        bridge: true,
      };
      const claude = {
        ...agent,
        id: "claude-code",
        name: "Claude Code",
        kind: "claude",
      };
      const chat = {
        id: "source",
        title: "Invitations",
        messageCount: 2,
        projectId: "atlas",
        updatedAt: now,
      };
      const defaults = {
        enabled,
        revision: 1,
        change: 0,
        selection: null,
        contextCharacters: 48000,
      };
      const feed: Feed = {
        scope: "a".repeat(64),
        turn: "first",
        result: reply,
      };
      const configurations = new Map<string, typeof defaults>();
      let config = { ...defaults };
      function waitForRelease() {
        return new Promise((resolve) =>
          window.addEventListener("fixture-release", resolve, { once: true }),
        );
      }
      let version = 0;
      const dismissed = new Set<string>();
      const canvas = document.createElement("canvas");
      const data = canvas.toDataURL().split(",")[1];
      const file = {
        id: "original",
        name: "test.png",
        mimeType: "image/png",
        size: atob(data).length,
      };

      function publish() {
        const turn = {
          provider: agent.id,
          model: model.id,
          id: feed.turn ?? "first",
          text: feed.output ?? "",
          ...(feed.context && { context: feed.context }),
          status: feed.status ?? "completed",
          permissions: feed.permission
            ? [{ id: "p", tool: "Test", description: "Use test tool" }]
            : [],
          question: feed.question
            ? {
                id: "q",
                questions: [
                  { id: "name", prompt: "Which name?", allowFreeText: true },
                ],
              }
            : null,
          subagents: Array.from({ length: 5 }, (_, i) => ({
            id: `agent-${i}`,
            name: `Reviewer ${i}`,
            task: "Review example",
            status: i === 0 && feed.active ? "running" : "completed",
            position: { offset: 0, order: i + 1 },
          })),
        };
        const settings: Record<string, Json> = { themes: {} };
        if (!feed.legacy) settings.scope = feed.scope ?? "";
        const plugins = {
          browser: { proxyVersion: 1 },
          chats: [chat, { ...chat, id: "another", title: "Agenda" }],
          projects: [{ id: "atlas", name: "Atlas" }],
          providers: {
            items: [
              feed.permissionModes
                ? { ...agent, permissionModes: feed.permissionModes }
                : agent,
              claude,
            ],
            turns: { source: turn },
          },
          settings,
          secrets: feed.secret ? { source: "request" } : null,
          "computer-use": feed.review
            ? {
                owner: "studio",
                scope: "runtime",
                platform: "macos",
                arch: "aarch64",
                version: "0.87.0",
                phase: "ready",
                installed: true,
                tools: ["type"],
                session: {
                  id: "access",
                  chatId: chat.id,
                  provider: agent.id,
                  mode: "window",
                  route: "auto",
                  tools: ["type"],
                  status: "connected",
                  ticket: "one",
                  expiresAt: now + 900000,
                },
              }
            : null,
          "concurrency-limit": {
            globalLimit: feed.pause === "global" ? 0 : null,
            hostOverrides:
              feed.pause === "host" ? [{ hostId: "studio", limit: 0 }] : [],
            revision: 1,
            writer: "studio",
            maxRunning: 16,
          },
          [key]: {
            ...config,
            changedGeneration: feed.changedGeneration ?? null,
          },
        };
        publishTo({
          local: mobile ? null : (feed.node ?? "studio"),
          nodes: {
            [feed.node ?? "studio"]: {
              online: feed.online ?? true,
              snapshot: { revision: ++version, plugins },
            },
            ...Object.fromEntries(
              (feed.peers ?? []).map((scope, index) => [
                `peer-${index}`,
                {
                  online: !feed.peerOffline,
                  snapshot: {
                    revision: version,
                    plugins: { settings: { scope } },
                  },
                },
              ]),
            ),
          },
        });
      }

      window.addEventListener("fixture-state", (e) => {
        const next = (e as CustomEvent<Feed>).detail;
        const owner = () => JSON.stringify([feed.node ?? "studio", feed.scope]);
        const previous = owner();
        Object.assign(feed, next);
        if (previous !== owner()) {
          configurations.set(previous, config);
          config = configurations.get(owner()) ?? { ...defaults };
        }
        if (next.change !== undefined) config.change = next.change;
        if (next.revision !== undefined) config.revision = next.revision;
        if (next.enabled !== undefined) config.enabled = next.enabled;
        publish();
      });

      async function run(target: string, action: Action): Promise<Json> {
        if (target !== (feed.node ?? "studio")) throw Error("Unexpected node");
        const payload = action.payload as Record<string, Json>;
        if (action.plugin === "computer-use") {
          if (action.action === "review")
            return {
              id: "access",
              target: "Editor",
              ticket: "one",
              proof: "reviewed",
              tool: "type",
              label: "Note",
              parameter: "abcdef ".repeat(70),
            };
          if (action.action === "decide")
            document.body.dataset.decision = JSON.stringify(payload);
          return null;
        }
        if (action.plugin === key) {
          calls.push(action);
          document.body.dataset.calls = JSON.stringify(calls);
          if (action.action === "configure") {
            if (payload.scope !== feed.scope)
              throw Error("Wrong settings scope");
            const owner = config;
            if (feed.holdSettings) await waitForRelease();
            Object.assign(owner, {
              enabled: payload.enabled,
              contextCharacters: payload.contextCharacters,
              selection: payload.selection,
              revision: owner.revision + 1,
            });
            if (owner === config) publish();
            return { ...owner };
          }
          if (action.action === "models") {
            const catalog = feed.catalog;
            const available = feed.modelCount
              ? Array.from({ length: feed.modelCount }, (_, index) => ({
                  id: `variant-${index + 1}`,
                  name:
                    index === 50
                      ? "Extended model ".padEnd(96, "x")
                      : index === 99
                        ? "Zulu model"
                        : `Model ${index + 1}`,
                }))
              : feed.scope === "b".repeat(64)
                ? [{ id: "other", name: "Other group" }]
                : [{ id: "small", name: "Small" }];
            if (feed.holdModels) await waitForRelease();
            if (catalog === "error") throw Error("unavailable");
            if (catalog) return catalog;
            return payload.provider === "codex"
              ? available
              : { error: "auth_required" };
          }
          if (action.action === "cancel") return null;
          const generation = `${feed.scope}-${feed.turn}`;
          if (action.action === "dismiss") {
            dismissed.add(generation);
            return { status: "dismissed" };
          }
          if (action.action === "ensure" && feed.unknown)
            throw Error("outcome_unknown");
          const suggestion = feed.result ?? reply;
          if (feed.hold && action.action === "ensure") await waitForRelease();
          if (feed.generating) return { status: "generating", generation };
          if (dismissed.has(generation)) return { status: "dismissed" };
          return { status: "ready", generation, suggestion };
        }
        switch (action.action) {
          case "models":
            return [model];
          case "messages":
            return {
              hasMore: false,
              messages: [
                {
                  id: 1,
                  role: "user",
                  text: "Write two invitations for $x+1$ guests.",
                  createdAt: now - 50,
                  attachments: [file],
                },
                {
                  id: 2,
                  turnId: feed.savedTurn ?? feed.turn ?? "first",
                  role: "assistant",
                  text: transcript,
                  createdAt: now,
                },
              ],
            };
          case "attachment":
            return { data };
          case "details":
            return {
              id: payload.turnId,
              status: "completed",
              provider: agent.id,
              model: model.id,
              text: "",
            };
          case "skills":
            return {
              supported: true,
              multiple: true,
              skills: [{ name: "review", description: "Review code" }],
            };
          case "search":
            return { paths: ["src/header.tsx"] };
          case "file":
            return { size: 4, version: "a".repeat(64), data: btoa("test") };
          case "transcribe":
            document.body.dataset.transcribing = "true";
            await waitForRelease();
            return { text: "From voice" };
          case "send":
          case "create":
          case "steer":
            document.body.dataset.sent = "true";
            throw Error("A prediction cannot submit or create a turn");
          default:
            return null;
        }
      }
      if (mobile) {
        publishTo = (view) => window.__infReceive?.({ type: "view", view });
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") publish();
            if (message.type !== "dispatch") return;
            const { id, action, target } = message;
            void run(target, action).then(
              (Ok) =>
                window.__infReceive?.({ type: "response", id, result: { Ok } }),
              (error) =>
                window.__infReceive?.({
                  type: "response",
                  id,
                  result: { Err: error.message },
                }),
            );
          },
        };
      } else {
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
                publishTo = (view) => args.onUpdate.onmessage(view);
                publish();
              } else if (command === "dispatch")
                return run(args.target, args.action);
              return null;
            },
          },
        });
      }
    },
    { mobile, enabled, reply, transcript },
  );

  await page.goto(origin);
  if (mobile && (page.viewportSize()?.width ?? 0) < 700)
    await page.getByRole("button", { name: workbench.open, exact: true }).tap();
  await page
    .getByText("Invitations", { exact: true })
    .filter({ visible: true })
    .first()
    .click();
  const composer = page.locator("[data-chat-composer]");
  const input = composer.locator("textarea");
  const hint = composer.locator("[data-composer-prediction]");
  await input.waitFor();
  const feed = (...details: Feed[]) =>
    page.evaluate((updates) => {
      for (const detail of updates)
        window.dispatchEvent(new CustomEvent("fixture-state", { detail }));
    }, details);
  const calls = () =>
    page.evaluate(
      () => JSON.parse(document.body.dataset.calls ?? "[]") as Action[],
    );
  const release = () =>
    page.evaluate(() => window.dispatchEvent(new Event("fixture-release")));
  return { composer, input, hint, feed, calls, release, errors };
}
