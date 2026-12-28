import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function open(page: Page) {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "preview")
    .replace(localeMarker, "ru");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.abort(),
  );
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const now = Date.now();
    const pageSource = `<style>
      section{display:grid;gap:12px;padding:18px;border-radius:var(--radius);background:var(--muted)}
      header{display:flex;align-items:center;justify-content:space-between;font-weight:600}
      button{color:inherit;border:1px solid var(--border);border-radius:8px;background:var(--card);padding:4px 10px;cursor:pointer}
      #chart{height:8px;border-radius:6px;overflow:hidden;background:var(--border)}
      #fill{width:35%;height:100%;border-radius:6px;background:#46a383}
    </style>
    <section>
      <header>Готовность отчёта <output>35%</output></header>
      <div id="chart"><div id="fill"></div></div>
      <div><button onclick="update()">Следующий этап</button></div>
    </section>
    <script>
      function update(){
        document.querySelector("output").textContent="70%";
        document.querySelector("#fill").style.width="70%";
      }
      try { parent.document.body.dataset.leaked = "yes" } catch { document.body.dataset.isolated = "yes" }
    </script>`;
    const fence = `Готовность по этапам\n\n\`\`\`inline-vis\n${pageSource}\n`;
    const closed = `${fence}\`\`\``;
    const content = `${closed}\n\n::inline-vis{file="report/index.html" height="100"}\n\n::inline-vis{source="thread-storage" file="reports/notes.md" height="80"}`;
    const files: Record<string, string> = {
      "report/index.html":
        '<link rel="stylesheet" href="css/style.css"><div id="container">Сводка</div><script src="../update.js"></script>',
      "report/css/style.css":
        '@import "base.css"; #container { height: 140px; background: url("../../reports-icon.svg") no-repeat right; }',
      "report/css/base.css": "#container { color: rgb(70, 163, 131); }",
      "reports-icon.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="10"><circle cx="10" cy="5" r="4" fill="green"/></svg>',
      "update.js":
        'document.getElementById("container").textContent = "Диаграмма из файла"',
      "reports/notes.md": `# Заметки\n\n![Успех](chart.svg)\n\n[Подробнее](extra.md)\n\n${"Строка документа\n\n".repeat(20)}<script>parent.postMessage('bad','*')</script>`,
      "reports/extra.md": "**Конец отчёта**",
      "reports/chart.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="10"><rect width="32" height="10" fill="#46a383"/></svg>',
    };
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.clip = text;
        },
      },
    });
    let phase = 0;
    let enabled = true;
    let missing = false;
    let revision = 0;
    const reads: string[] = [];
    const turn = {
      id: "turn",
      status: "completed",
      provider: "demo",
      text: "",
    };
    function publish() {
      const chats = [
        {
          id: "chat",
          title: "Тест диаграмм",
          updatedAt: now,
          messageCount: phase >= 2 ? 2 : 1,
        },
      ];
      const turns = {
        chat:
          phase >= 2
            ? turn
            : {
                ...turn,
                text: phase === 0 ? fence : closed,
                status: "running",
              },
      };
      const plugins = {
        "inline-vis": {
          manifest: {
            id: "inline-vis",
            api: 1,
            title: "Preview",
            version: "1.0.0",
            methods: ["preview"],
            calls: [],
            slot: "chat-renderer.blocks",
          },
          required: false,
          writer: "linux",
          revision: ++revision,
          digest: null,
          status: enabled ? "enabled" : "disabled",
        },
      };
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: {
            linux: {
              online: true,
              snapshot: {
                revision,
                plugins: { chats, plugins, providers: { items: [], turns } },
              },
            },
          },
        },
      });
    }
    window.addEventListener("advance", () => {
      phase++;
      publish();
    });
    window.addEventListener("toggle", () => {
      enabled = !enabled;
      publish();
    });
    window.addEventListener("edit-script", () => {
      files["update.js"] =
        'document.getElementById("container").textContent = "Обновлённая диаграмма"';
    });
    window.addEventListener("missing-once", () => {
      missing = true;
    });
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        let Ok: Json = null;
        if (action.action === "messages") {
          const messages = [
            {
              id: 1,
              text: '::inline-vis{file="hidden.md"}',
              role: "user",
              createdAt: now,
              turnId: "turn",
            },
          ];
          if (phase >= 2)
            messages.push({
              id: 2,
              text: phase > 2 ? `${content}\n\n${content}` : content,
              role: "assistant",
              createdAt: now,
              turnId: "turn",
            });
          Ok = { messages, hasMore: false };
        } else if (action.action === "details") Ok = turn;
        else if (action.plugin === "inline-vis") {
          const input = action.payload as {
            id: string;
            source: string;
            file: string;
            asset?: string;
            offset: number;
          };
          const path = input.asset ?? input.file;
          if (
            !enabled ||
            input.id !== "chat" ||
            input.offset !== 0 ||
            target !== "linux" ||
            action.action !== "preview" ||
            (path.startsWith("reports/") ? "thread-storage" : "workspace") !==
              input.source ||
            !(path in files)
          )
            throw Error("Unexpected preview request");
          reads.push(path);
          document.body.dataset.reads = reads.join(",");
          if (missing && path === "report/index.html") {
            missing = false;
            window.__infReceive?.({
              type: "response",
              id,
              result: { Err: "unavailable" },
            });
            return;
          }
          const bytes = new TextEncoder().encode(files[path]);
          Ok = {
            data: btoa(String.fromCharCode(...bytes)),
            size: bytes.length,
            sha256: "a".repeat(64),
          };
        } else if (
          action.plugin === "plugins" &&
          ["enable", "disable"].includes(action.action)
        ) {
          enabled = action.action === "enable";
          document.body.dataset.toggle = action.action;
          publish();
        }
        window.__infReceive?.({ type: "response", id, result: { Ok } });
      },
    };
  });
  await page.goto(appOrigin);
  await page
    .locator(".workspace-sidebar")
    .getByText("Тест диаграмм", { exact: true })
    .click();
}

test("inline previews follow streaming, history and the shared plugin switch in the packaged WebView", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 880 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await open(page);
    const signal = (event: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), event);
    const inline = page.locator('iframe[title="Визуализация"]');
    await page.getByText("Готовлю визуализацию…").waitFor();
    expect(await page.locator("iframe").count()).toBe(0);
    await signal("advance");
    const frame = inline.contentFrame();
    await frame.locator("body[data-isolated=yes]").waitFor();
    expect(await page.getAttribute("body", "data-leaked")).toBeNull();
    expect(await inline.getAttribute("sandbox")).toBe("allow-scripts");
    // Let the first size report settle before targeting the button inside
    // the frame. Resizing the preview also repositions the conversation.
    await page.waitForFunction(() => {
      const iframe = document.querySelector("iframe");
      return iframe && iframe.offsetHeight >= 80 && iframe.offsetHeight < 200;
    });
    await frame.getByRole("button", { name: "Следующий этап" }).click();
    await frame.getByText("70%").waitFor();
    await page.getByRole("button", { name: "Показать HTML" }).click();
    const source = page.locator('[data-slot="inline-vis"] pre');
    await source.locator("code span[style*='color']").first().waitFor();
    expect(await source.locator("script, style, button").count()).toBe(0);
    await page.getByRole("button", { name: "Скрыть HTML" }).click();
    await signal("advance");
    const file = page.locator('iframe[title="report/index.html"]');
    const chart = file.contentFrame().getByText("Диаграмма из файла");
    await chart.waitFor();
    expect(await chart.evaluate((e) => getComputedStyle(e).color)).toBe(
      "rgb(70, 163, 131)",
    );
    expect(
      await chart.evaluate((e) => getComputedStyle(e).backgroundImage),
    ).toContain("data:image/svg+xml;base64,");
    expect(await file.evaluate((e) => e.clientHeight)).toBe(100);
    await frame.getByText("70%").waitFor();
    const markdown = page.locator('[data-slot="inline-vis-document"]');
    await markdown.getByRole("button", { name: "Показать полностью" }).click();
    await markdown.locator('img[alt="Успех"]').waitFor();
    await markdown
      .getByRole("button", { name: "Скопировать Markdown" })
      .click();
    await page.waitForFunction(() =>
      document.body.dataset.clip?.startsWith("# Заметки"),
    );
    await markdown.getByRole("button", { name: "Подробнее" }).click();
    await page.getByRole("dialog").getByText("Конец отчёта").waitFor();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 360, height: 690 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(360);
    await frame.getByText("70%").waitFor();
    await markdown.getByRole("button", { name: "Свернуть" }).click();
    const before = await page.getAttribute("body", "data-reads");
    expect(before?.split(",").sort()).toEqual(
      [
        "report/index.html",
        "report/css/style.css",
        "report/css/base.css",
        "reports-icon.svg",
        "update.js",
        "reports/notes.md",
        "reports/chart.svg",
        "reports/extra.md",
      ].sort(),
    );
    await signal("edit-script");
    const report = page
      .locator('[data-slot="inline-vis"]')
      .filter({ has: file });
    await report.getByRole("button", { name: "Обновить файл" }).click();
    await file.contentFrame().getByText("Обновлённая диаграмма").waitFor();
    await signal("missing-once");
    await report.getByRole("button", { name: "Обновить файл" }).click();
    await page
      .getByText("report/index.html · Не удалось открыть файл")
      .waitFor();
    expect(await file.count()).toBe(0);
    await page.getByRole("button", { name: "Загрузить ещё раз" }).click();
    await file.contentFrame().getByText("Обновлённая диаграмма").waitFor();
    await frame.getByText("70%").waitFor();
    const after = await page.getAttribute("body", "data-reads");
    await signal("toggle");
    await page.locator("iframe").first().waitFor({ state: "detached" });
    expect(await markdown.count()).toBe(0);
    await page.getByText(/::inline-vis\{file="report\/index.html"/).waitFor();
    expect(await page.getAttribute("body", "data-reads")).toBe(after);
    await page.getByRole("button", { name: "Плагины", exact: true }).click();
    const toggle = page.getByRole("switch", { name: "Визуализации в чате" });
    expect(await toggle.isChecked()).toBe(false);
    await toggle.click();
    await page.locator('body[data-toggle="enable"]').waitFor();
    await page.getByRole("button", { name: "Назад", exact: true }).click();
    await frame.getByText("35%").waitFor();
    await page.setViewportSize({ width: 1100, height: 880 });
    await report.getByRole("button", { name: "Показать HTML" }).click();
    await markdown.getByRole("button", { name: "Показать полностью" }).click();
    await signal("advance");
    const side = page.locator(".workspace-sidebar");
    await side.getByRole("button", { name: "Новый чат", exact: true }).click();
    await markdown.waitFor({ state: "detached" });
    await side.getByText("Тест диаграмм", { exact: true }).click();
    await markdown.nth(1).scrollIntoViewIfNeeded();
    await markdown.first().getByRole("button", { name: "Свернуть" }).waitFor();
    await markdown
      .nth(1)
      .getByRole("button", { name: "Показать полностью" })
      .waitFor();
    await report.first().getByRole("button", { name: "Скрыть HTML" }).waitFor();
    await report
      .nth(1)
      .getByRole("button", { name: "Показать HTML" })
      .waitFor();
    expect(
      await page.getByRole("button", { name: "Скрыть HTML" }).count(),
    ).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
