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
import type { Plan, Task } from "../../../../plugins/automations/model";
import copy from "./automations.ru.json";

const desktopOrigin = "https://tauri.localhost";
export const desktop = await Bun.file(
  join(import.meta.dir, "../../dist/index.html"),
).exists();
export const day = Date.UTC(2027, 0, 25, 9);
export const plan: Plan = {
  title: copy.title,
  target: "source",
  timezone: "local",
  schedule: { kind: "delay", minutes: 60 },
  steps: [copy.step],
};

export async function openFixture(
  page: Page,
  mobile: boolean,
  group = false,
  conversation?: {
    prompt: string;
    reply: string;
    proposal?: Plan;
    provider?: string;
    providerKind?: string;
    catalogKind?: string;
    history?: boolean;
    unknown?: boolean;
    error?: string;
  },
  sourceCount = 2,
) {
  const origin = mobile ? appOrigin : desktopOrigin;
  const html = (require("../../dist-mobile/page.js") as string)
    .replace(channelMarker, "automations")
    .replace(localeMarker, "ru");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (mobile && url.href === appOrigin)
      return route.fulfill({ contentType: "text/html", body: html });
    if (!mobile && url.origin === origin)
      return route.fulfill({
        path: join(
          import.meta.dir,
          "../../dist",
          url.pathname === "/" ? "index.html" : url.pathname,
        ),
      });
    return route.abort();
  });
  const entry = official.find((p) => p.manifest.id === "automations");
  await page.clock.setFixedTime(day);
  await page.addInitScript(
    ({ mobile, plan, entry, day, copy, group, conversation, sourceCount }) => {
      localStorage.setItem("inf.codes.language", "ru");
      let enabled = localStorage.getItem("test-enabled") !== "no";
      let confirmed = false;
      let otherGroup = false;
      let changedScope = false;
      let hold = false;
      const pending: (() => void)[] = [];
      let revision = 1;
      let localVersion = 1;
      let remoteVersion = 1;
      let frame = 0;
      let streamed = "";
      let publishTo: (view: NetworkView) => void = () => {};
      const agent = {
        provider: conversation?.provider ?? "codex",
        model: conversation ? "gpt-6.3-astra" : "gpt-5.4",
      };
      const turn = {
        id: "turn",
        status: conversation?.error ? "failed" : "completed",
        text: "",
        ...agent,
        ...(conversation?.providerKind && {
          providerKind: conversation.providerKind,
        }),
        ...(conversation?.error && { error: conversation.error }),
      };
      const chat = {
        id: "source",
        title: copy.chat,
        messageCount: conversation?.error ? 1 : 2,
        projectId: "project",
        updatedAt: day,
      };
      const result = {
        ...chat,
        id: "result",
        title: copy.result,
        updatedAt: day - 60_000,
      };
      const additional = Array.from(
        { length: sourceCount - 2 },
        (_, index) => ({
          ...chat,
          id: `source-${index + 3}`,
          title: ["Atlas", "Aqua", "Quartz"][index] ?? `Source ${index + 3}`,
          updatedAt: result.updatedAt - index - 1,
        }),
      );
      const replies = Object.fromEntries(
        additional.map(({ id }) => [id, { ...turn, id: `turn-${id}` }]),
      );
      const local: Task[] = [];
      const remote: Task[] = [];
      const delivery: Json[] = [];
      let remoteOnline = true;
      let queued = false;
      const writes: Action[] = [];
      const retries: Action[] = [];
      const original = { ...turn };
      if (conversation?.history) {
        for (let index = 1; index <= 19; index++) {
          const turnId = `later-${index}`;
          delivery.push(
            {
              id: index * 2 + 1,
              turnId,
              role: "user",
              text: copy.check,
              createdAt: day + index * 2,
            },
            {
              id: index * 2 + 2,
              turnId,
              role: "assistant",
              text: copy.otherResult,
              createdAt: day + index * 2 + 1,
            },
          );
          Object.assign(turn, {
            id: turnId,
            provider: "later",
            providerKind: "acp",
          });
        }
        chat.messageCount += delivery.length;
      }
      const proposalTurn = conversation?.error ? "retried" : original.id;
      let recovered = false;
      window.addEventListener("test-catalog-ready", () => {
        recovered = true;
        publish();
      });
      const rule = { ...plan, timezone: "Europe/Moscow" };
      window.addEventListener("test-pairing", () => {
        otherGroup = !otherGroup;
        publish();
      });
      window.addEventListener("test-scope", () => {
        changedScope = !changedScope;
        publish(false, undefined, true);
      });
      window.addEventListener("test-hold", () => {
        hold = true;
        publish(false, "macbook");
      });
      window.addEventListener("test-release", () => {
        hold = false;
        for (const resolve of pending.splice(0)) resolve();
        document.body.dataset.pending = "0";
      });
      window.addEventListener("test-agent", () => {
        turn.id = "new-turn";
        publish();
      });
      window.addEventListener("test-token", () => {
        streamed += "x";
        publish(true);
      });
      window.addEventListener("test-enable", () => {
        enabled = true;
        publish();
      });
      window.addEventListener("test-disable", () => {
        enabled = false;
        publish();
      });
      window.addEventListener("test-greeting-result", () => {
        const task = local[0];
        const at = Date.now();
        if (!confirmed || !task?.nextAt || at < task.nextAt) return;
        const turnId = "scheduled";
        delivery.push(
          {
            id: 3,
            role: "user",
            turnId,
            text: task.plan.steps[0],
            createdAt: at,
          },
          {
            id: 4,
            role: "assistant",
            turnId,
            text: copy.greetingResult,
            createdAt: at,
          },
        );
        task.nextAt = null;
        task.recent = [
          {
            id: "greeting-run",
            chatId: chat.id,
            startedAt: at,
            status: "completed",
            step: 0,
            total: 1,
            timezone: task.plan.timezone,
            error: null,
          },
        ];
        task.version++;
        chat.messageCount += delivery.length;
        chat.updatedAt = at;
        turn.id = turnId;
        publish(false, "macbook");
      });
      if (group) {
        const base = {
          version: 1,
          source: "source",
          agent,
          projectId: "project",
          paused: false,
          notice: null,
          active: null,
          recent: [],
        };
        const run = {
          id: "run",
          chatId: "result",
          startedAt: day - 3 * 3_600_000,
          timezone: rule.timezone,
        };
        const weekday = { kind: "cron", expression: "0 9 * * 1-5" } as const;
        local.push(
          { ...base, id: "shared", plan: rule, nextAt: day + 3_600_000 },
          {
            ...base,
            id: "pipeline",
            plan: {
              ...rule,
              title: copy.weekly,
              steps: [copy.step, copy.second],
              target: "new",
              schedule: weekday,
            },
            nextAt: day + 21 * 3_600_000,
            recent: [
              { ...run, status: "completed", step: 1, total: 2, error: null },
            ],
          },
        );
        remote.push(
          {
            ...base,
            id: "shared",
            plan: {
              ...rule,
              title: copy.monitor,
              steps: [copy.check],
              timezone: "UTC",
              schedule: { kind: "cron", expression: "0 * * * *" },
            },
            nextAt: day + 3_600_000,
            recent: [
              {
                ...run,
                timezone: "UTC",
                status: "completed",
                step: 0,
                total: 1,
                error: null,
              },
            ],
          },
          {
            ...base,
            id: "pipeline",
            paused: true,
            plan: {
              ...rule,
              title: copy.audit,
              steps: [copy.check, copy.denied, copy.after],
              target: "new",
            },
            nextAt: null,
            recent: [
              {
                ...run,
                status: "failed",
                step: 1,
                total: 3,
                error: "permission_required",
              },
            ],
          },
        );
        window.addEventListener("test-more", () => {
          for (let i = 0; i < 36; i++) {
            (i % 2 ? local : remote).push({
              ...base,
              id: `many-${i}`,
              plan: { ...rule, title: `${copy.remaining[i % 4]} ${i}` },
              nextAt: day + (23 + i) * 3_600_000,
            });
          }
          publish();
        });
        window.addEventListener("test-full", () => {
          for (const tasks of [local, remote]) {
            while (tasks.length < 24) {
              tasks.push({
                ...base,
                id: `retained-${tasks.length}`,
                plan: rule,
                nextAt: null,
                recent: [
                  {
                    ...run,
                    status: "completed",
                    step: 0,
                    total: 1,
                    error: null,
                  },
                ],
              });
            }
          }
          publish();
        });
        window.addEventListener("test-offline", () => {
          remoteOnline = false;
          publish();
        });
        function activate(waiting: boolean) {
          queued = waiting;
          local[0].active = {
            ...run,
            status: "running",
            step: 0,
            total: 1,
            error: null,
          };
          local[0].nextAt = null;
          publish();
        }
        window.addEventListener("test-queued", () => activate(true));
        window.addEventListener("test-running", () => activate(false));
        window.addEventListener("test-online", () => {
          remoteOnline = true;
          remote[0].plan = { ...remote[0].plan, title: copy.updated };
          remote[0].version++;
          publish();
        });
        window.addEventListener("test-empty", () => {
          local.length = 0;
          remote.length = 0;
          publish();
        });
      }
      const raw = ["```automations", JSON.stringify(plan), "```"].join("\n");
      function publish(textOnly = false, owner?: string, keepVersions = false) {
        ++frame;
        if (!textOnly && !otherGroup && !keepVersions) {
          if (!owner || owner === "macbook") ++localVersion;
          if (!owner || owner === "linux") ++remoteVersion;
          if (!owner) ++revision;
        }
        const settings = { scope: (changedScope ? "b" : "a").repeat(64) };
        const current = {
          ...entry,
          status: enabled ? "enabled" : "disabled",
          revision,
          writer: "macbook",
        };
        publishTo({
          local: mobile ? null : "macbook",
          ...(mobile && { phoneId: otherGroup ? "other-phone" : "phone" }),
          nodes: {
            ...(group && {
              linux: {
                online: remoteOnline,
                snapshot: {
                  revision: frame,
                  plugins: {
                    settings,
                    plugins: { automations: current } as unknown as Json,
                    automations: remoteVersion,
                    chats: [{ ...chat, title: copy.otherChat }, result],
                    projects: [{ id: "project", name: copy.otherProject }],
                    providers: {
                      turns: { source: turn, result: { ...turn, id: "other" } },
                      items: [
                        {
                          id: "codex",
                          kind: "codex",
                          available: true,
                          enabled: true,
                          name: "Codex",
                        },
                      ],
                    },
                  },
                },
              },
            }),
            macbook: {
              online: true,
              snapshot: {
                revision: frame,
                plugins: {
                  // In the two-node fixture only the newer peer publishes a scope.
                  ...(!group && { settings }),
                  plugins: { automations: current } as unknown as Json,
                  automations: localVersion,
                  chats: [chat, result, ...additional],
                  projects: [{ id: "project", name: copy.project }],
                  providers: {
                    turns: {
                      ...replies,
                      source: turn,
                      result: {
                        ...turn,
                        id: "other",
                        ...(textOnly && { status: "running", text: streamed }),
                        ...(queued && {
                          status: "queued",
                          queue: { scope: "host", position: 1, limit: 0 },
                        }),
                      },
                    },
                    items: [
                      {
                        id: agent.provider,
                        kind: changedScope
                          ? "acp"
                          : (conversation?.catalogKind ?? "codex"),
                        available: true,
                        enabled: true,
                        name: "Codex",
                      },
                    ],
                  },
                },
              },
            },
          },
        });
      }
      function run(target: string, action: Action): Json {
        if (target !== "macbook" && (!group || target !== "linux"))
          throw Error("wrong node");
        const rows = target === "macbook" ? local : remote;
        const data = action.payload as Record<string, Json>;
        if (action.plugin === "providers" && action.action === "retry") {
          retries.push(action);
          document.body.dataset.retries = JSON.stringify(retries);
          if (
            !recovered ||
            retries.length !== 1 ||
            data.turnId !== original.id ||
            !conversation?.error
          ) {
            throw Error("unexpected retry");
          }
          Object.assign(turn, {
            id: proposalTurn,
            status: "completed",
            retryOf: original.id,
            error: null,
          });
          const prompt = {
            id: 2,
            turnId: turn.id,
            role: "user",
            text: conversation.prompt,
            createdAt: day,
          };
          delivery.push(prompt, {
            id: 3,
            turnId: turn.id,
            role: "assistant",
            text: `${conversation.reply}\n\n${raw}`,
            createdAt: day + 1,
          });
          chat.messageCount += delivery.length;
          chat.updatedAt = day + 1;
          publish();
          return prompt;
        }
        if (action.action === "messages") {
          const source = data.id === "source";
          const turnId = source ? "turn" : "other";
          if (source && conversation?.history && !data.before)
            return { hasMore: true, messages: delivery.slice(-20) };
          if (source && conversation?.history && data.before !== 21)
            throw Error("wrong history cursor");
          // Reuse even the same marker for a different provider in group B.
          const otherText = changedScope && !conversation?.history;
          return {
            hasMore: false,
            messages: [
              {
                id: 1,
                role: "user",
                turnId,
                text: otherText
                  ? copy.check
                  : source
                    ? (conversation?.prompt ?? copy.prompt)
                    : copy.step,
                createdAt: day - 1000,
              },
              ...(source && conversation?.error
                ? []
                : [
                    {
                      id: 2,
                      role: "assistant",
                      turnId,
                      text: otherText
                        ? copy.otherResult
                        : source
                          ? conversation && !conversation.proposal
                            ? conversation.reply
                            : `${conversation?.reply ?? copy.reply}\n\n${raw}`
                          : target === "linux"
                            ? copy.otherResult
                            : copy.resultText,
                      createdAt: day,
                    },
                  ]),
              ...(source ? delivery.slice(0, 18) : []),
            ],
          };
        }
        if (action.action === "details") {
          if (data.turnId === original.id) {
            const counts = document.body.dataset;
            counts.firstReads = String(Number(counts.firstReads || 0) + 1);
            if (changedScope && original.providerKind)
              return { ...original, providerKind: "acp" };
            return original;
          }
          return { ...turn, id: data.turnId };
        }
        if (action.action === "models")
          return [{ id: agent.model, name: agent.model, default: true }];
        if (action.plugin === "plugins") {
          enabled = action.action === "enable";
          localStorage.setItem("test-enabled", enabled ? "yes" : "no");
          publish();
          return null;
        }
        if (action.plugin !== "automations") return null;
        if (!enabled) throw Error("disabled action");
        if (action.action === "proposal") {
          const counts = document.body.dataset;
          counts.proposals = String(Number(counts.proposals || 0) + 1);
        }
        if (otherGroup || changedScope) {
          if (action.action === "proposal") return null;
          if (action.action === "list") return [];
          document.body.dataset.unexpected = action.action;
          throw Error("unexpected request in another group");
        }
        if (target === "linux" && !remoteOnline) throw Error("offline action");
        if (action.action === "proposal") {
          if (conversation && !conversation.proposal)
            throw Error("unexpected proposal lookup");
          if (data.source !== chat.id || data.turnId !== proposalTurn)
            throw Error("wrong proposal");
          return { agent, body: JSON.stringify(plan), confirmed };
        }
        if (action.action === "preview") {
          const timing = data.schedule as Plan["schedule"];
          document.body.dataset.previews = String(
            Number(document.body.dataset.previews || 0) + 1,
          );
          const now = Date.now();
          if (timing.kind === "once") {
            if (!timing.at) return { error: "date" };
            const nextAt = Date.parse(
              timing.at + (data.timezone === "UTC" ? "Z" : "+03:00"),
            );
            return nextAt > now ? { now, nextAt } : { error: "past" };
          }
          if (timing.kind === "cron" && timing.expression === "bad")
            return { error: "cron" };
          return {
            now,
            nextAt:
              timing.kind === "delay"
                ? now + timing.minutes * 60_000
                : day + 21 * 3_600_000,
          };
        }
        if (action.action === "list") {
          const counts = document.body.dataset;
          counts.lists = String(Number(counts.lists || 0) + 1);
          return structuredClone(rows);
        }
        if (action.action === "history") {
          const row = rows.find((row) => row.id === data.id);
          const run = [row?.active, ...(row?.recent ?? [])].find(
            (run) => run?.id === data.runId,
          );
          if (!row || !run) throw Error("wrong run");
          return row.plan.steps.map((text, index) => ({
            text,
            status:
              index < run.step
                ? "completed"
                : index === run.step
                  ? run.status
                  : "not_started",
          }));
        }
        writes.push(action);
        document.body.dataset.target = target;
        document.body.dataset.writes = JSON.stringify(writes);
        if (action.action === "create") {
          if (data.source !== chat.id || data.turnId !== proposalTurn)
            throw Error("wrong source");
          if (conversation?.unknown) return true;
          if (data.proposal) confirmed = true;
          rows.unshift({
            id: `task-${writes.length}`,
            version: 1,
            plan: data.plan as Plan,
            source: "source",
            agent,
            projectId: "project",
            paused: false,
            notice: null,
            active: null,
            recent: [],
            nextAt: nextAt((data.plan as Plan).schedule),
          });
        } else {
          const row = rows.find((row) => row.id === data.id);
          if (!row || row.version !== data.version)
            throw Error("invalid version");
          if (action.action === "delete") rows.splice(rows.indexOf(row), 1);
          else if (action.action === "edit") row.plan = data.plan as Plan;
          else row.paused = action.action === "pause";
          row.version++;
        }
        publish(false, target);
        if (action.action === "create") {
          const { id, version, nextAt } = rows[0];
          return { id, version, nextAt };
        }
        return true;
      }
      function nextAt(schedule: Plan["schedule"]) {
        if (schedule.kind === "delay")
          return Date.now() + schedule.minutes * 60_000;
        if (schedule.kind === "once") return Date.parse(`${schedule.at}+03:00`);
        return day + 21 * 3_600_000;
      }
      window.addEventListener("test-runs", () => {
        local.unshift({
          id: "weekday",
          version: 2,
          source: "source",
          agent,
          projectId: "project",
          paused: false,
          notice: null,
          plan: {
            ...rule,
            title: copy.weekly,
            target: "new",
            schedule: { kind: "cron", expression: "0 9 * * 1-5" },
            steps: [copy.step, copy.second],
          },
          active: null,
          nextAt: day + 21 * 3_600_000,
          recent: [
            {
              id: "run",
              chatId: "result",
              startedAt: day - 3 * 3_600_000,
              status: "completed",
              step: 1,
              total: 2,
              timezone: rule.timezone,
              error: null,
            },
          ],
        });
        publish();
      });
      function dispatch(target: string, action: Action) {
        const result = run(target, action);
        if (
          hold &&
          !changedScope &&
          action.plugin === "automations" &&
          (action.action === "list" || action.action === "proposal")
        ) {
          return new Promise<Json>((resolve) => {
            pending.push(() => resolve(result));
            document.body.dataset.pending = String(pending.length);
          });
        }
        return result;
      }
      if (mobile) {
        publishTo = (view) => window.__infReceive?.({ type: "view", view });
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") publish();
            if (message.type === "dispatch") {
              const respond = (Ok: Json) =>
                window.__infReceive?.({
                  type: "response",
                  id: message.id,
                  result: { Ok },
                });
              const result = dispatch(message.target, message.action);
              if (result instanceof Promise) void result.then(respond);
              else respond(result);
            }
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
                return dispatch(args.target, args.action);
              return null;
            },
          },
        });
      }
    },
    {
      mobile,
      plan: conversation?.proposal ?? plan,
      entry,
      day,
      copy,
      group,
      conversation,
      sourceCount,
    },
  );
  await page.goto(origin);
  if (group) return;
  if (mobile)
    await page.getByRole("button", { name: copy.open, exact: true }).tap();
  await page
    .getByText(copy.chat, { exact: true })
    .filter({ visible: true })
    .first()
    .click();
}
