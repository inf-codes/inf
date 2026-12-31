import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

// An in-memory test page with the real Inf registry, React controls and plugin.
// A stub Client answers every query locally. No live Core or dev server.
async function bundle() {
  const entry = resolve(import.meta.dir, "fixture.tsx");
  const result = await Bun.build({
    target: "browser",
    format: "iife",
    entrypoints: [entry],
    define: { "process.env.NODE_ENV": '"production"' },
    files: {
      [entry]: `
        import {createRoot} from "react-dom/client";
        import {Client, Registry, Runtime, Slot} from "@inf.codes/ui-runtime";
        import view from "../ui";
        const id = "inf.inline-vis";
        const registry = new Registry("fixture");
        const calls = window.calls = [];
        const bridge = () => calls.push("bridge");
        window.ReactNativeWebView = {postMessage:bridge};
        window.__TAURI__ = {core:{invoke:bridge}};
        window.addEventListener("message", bridge);
        const client = new Client(async (method,params)=>{
          if(method === "state.snapshot") return {identity:{nodeId:"node"}, plugins:[{id,enabled:true}]};
          calls.push({method,params});
          const {file} = params.params;
          if(file === "missing.md") throw Error("private diagnostic");
          if(file === "chart.html") return {format:"html",content:window.input};
          if(file === "slow.md") return new Promise(resolve => window.finish = resolve);
          return {format:"markdown",content:"# Report\\n\\n| Result |\\n|---|\\n| **42** |\\n\\n- [x] Done\\n\\n[Link](https://outside.invalid)\\n\\n![Photo](https://outside.invalid/photo)\\n\\n<script>parent.postMessage('bad','*')</script>"};
        });
        registry.register(id,view);
        registry.register("fixture", ui=>ui.slots.add("app.root/v1",()=>{
          const {useState} = React;
          const [data,show] = useState({html:window.input});
          window.show = show;
          return <Slot name="chat.widgets/v1" context={{preview:{tag:"INLINE_VIS",data,chatId:"chat",turnId:"turn"}}}/>;
        }));
        import * as React from "react";
        client.refresh().then(()=>createRoot(document.getElementById("root")).render(<Runtime client={client} registry={registry}/>));
      `,
    },
  });
  return result.outputs[0].text();
}

const html = `<!doctype html><html><head>
<base href="https://outside.invalid/">
<meta http-equiv="refresh" content="0;url=https://outside.invalid/refresh">
<link rel="preconnect" href="https://outside.invalid">
<style>@import 'https://outside.invalid/styles.css';</style>
<style>.title{font-size:21px;color:var(--primary)}</style></head>
<body onload="parent.ReactNativeWebView.postMessage('bad')">
<h1 class="title">Local chart</h1>
<svg viewBox="0 0 100 48"><rect width="25" height="48" fill="var(--primary)"/>
<foreignObject><iframe src="https://outside.invalid/frame"></iframe></foreignObject>
<image href="https://outside.invalid/image"/>
<animate attributeName="href" values="javascript:alert(1)"/></svg>
<a href="https://outside.invalid/go" target="_self" ping="https://outside.invalid/log">Read me</a>
<form action="https://outside.invalid/post"><input autofocus></form>
<script>parent.postMessage('bad','*');parent.__TAURI__.core.invoke('bad')</script>
<img src="https://outside.invalid/x" onerror="parent.postMessage('bad','*')" alt="Blocked">
<div style="background:url(https://outside.invalid/style)">Text</div>
<details><summary>More</summary>Offline</details></body></html>`;

declare global {
  interface Window {
    input: string;
    show(data: object): void;
    calls: unknown[];
    finish(value: object): void;
  }
}

test.if(process.env.INF_INLINE_VIS_BROWSER === "1")(
  "sandboxed HTML and workspace reports on desktop and phone layouts",
  async () => {
    const script = await bundle();
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
    });
    try {
      for (const width of [1120, 360]) {
        const page = await browser.newPage({
          viewport: { width, height: 780 },
          hasTouch: width < 400,
        });
        const errors: string[] = [];
        const attempted: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.setDefaultTimeout(4000);
        await page.route("**/*", (route) => {
          const url = route.request().url();
          if (url === "https://fixture.invalid/")
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html>
              <head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
              <style>:root{--primary:#125234;--foreground:#111;--background:white}iframe{display:block;width:100%;border:0}</style></head>
              <body><div id="root"></div></body></html>`,
            });
          attempted.push(url);
          return route.abort();
        });
        await page.goto("https://fixture.invalid/");
        await page.evaluate((input) => {
          window.input = input;
        }, html);
        await page.addScriptTag({ content: script });
        const frame = page.frameLocator("iframe");
        const host = page.locator("iframe");
        await frame.getByText("Local chart").waitFor();
        expect(await host.getAttribute("sandbox")).toBe("");
        expect(await host.getAttribute("referrerpolicy")).toBe("no-referrer");
        expect(
          await host.evaluate(
            (node) => (node as HTMLIFrameElement).contentDocument === null,
          ),
        ).toBe(true);
        expect(
          await frame
            .locator(
              "script,iframe,form,input,img,link,base,[href],[src],[onload],meta[http-equiv=refresh],foreignObject,animate",
            )
            .count(),
        ).toBe(0);
        expect(await frame.locator("svg rect").count()).toBe(1);
        const csp = await frame
          .locator("meta[http-equiv=Content-Security-Policy]")
          .getAttribute("content");
        for (const source of [
          "default-src",
          "connect-src",
          "script-src",
          "img-src",
          "frame-src",
          "form-action",
          "base-uri",
          "object-src",
        ])
          expect(csp).toContain(source + " 'none'");
        expect(
          await frame.locator("h1").evaluate((n) => getComputedStyle(n).color),
        ).toBe("rgb(18, 82, 52)");
        await frame.getByText("Read me").click();
        await frame.getByText("More").click();
        expect(await frame.locator("details").getAttribute("open")).toBe("");
        await page.getByRole("button", { name: "Expand preview" }).click();
        expect(await host.getAttribute("height")).toBe("800");
        await page.getByRole("button", { name: "Show source" }).click();
        expect(await page.locator("pre code").textContent()).toBe(html);
        expect(await host.count()).toBe(0);
        await page.getByRole("button", { name: "Show preview" }).click();
        await frame.getByText("Local chart").waitFor();
        const reloaded = page.waitForEvent(
          "framenavigated",
          (frame) => frame.url() === "about:srcdoc",
        );
        await page.evaluate(() =>
          document.documentElement.style.setProperty("--primary", "#abcdef"),
        );
        await reloaded;
        await frame.locator("h1").waitFor();
        expect(
          await frame.locator("h1").evaluate((n) => getComputedStyle(n).color),
        ).toBe("rgb(171, 205, 239)");

        const show = (directive: string) =>
          page.evaluate(
            (value) => window.show({ directive: value }),
            directive,
          );
        await show('::inline-vis{file="../forbidden.md"}');
        await page.getByRole("alert").waitFor();
        expect(await page.evaluate(() => window.calls)).toEqual([]);
        await show('::inline-vis{file="chart.html" height="80"}');
        await page.locator('iframe[title="chart.html"]').waitFor();
        expect(await host.getAttribute("height")).toBe("80");
        await frame.getByText("Local chart").waitFor();
        await show('::inline-vis{file="slow.md"}');
        await page.waitForFunction(() => !!window.finish);
        await show('::inline-vis{file="report.md" height="480"}');
        await frame.getByText("Report").waitFor();
        await page.evaluate(() =>
          window.finish({ format: "markdown", content: "Stale" }),
        );
        expect(await frame.locator("td strong").textContent()).toBe("42");
        expect(await frame.locator("body").textContent()).toContain("☑");
        expect(await frame.locator("script,img,[href],input").count()).toBe(0);
        expect(await host.getAttribute("height")).toBe("480");
        await page.getByRole("button", { name: "Reload file" }).click();
        await frame.getByText("Report").waitFor();
        await show('::inline-vis{file="missing.md"}');
        await page.getByRole("alert").waitFor();
        expect(await page.locator("body").textContent()).not.toContain(
          "private diagnostic",
        );
        await page.getByRole("button", { name: "Retry" }).click();
        await page.getByRole("alert").waitFor();
        expect(await page.evaluate(() => window.calls)).toEqual(
          [
            "chart.html",
            "slow.md",
            "report.md",
            "report.md",
            "missing.md",
            "missing.md",
          ].map((file) => ({
            method: "plugin.call",
            params: {
              plugin: "inf.inline-vis",
              method: "preview",
              params: { chatId: "chat", file },
            },
          })),
        );
        expect(attempted).toEqual([]);
        expect(errors).toEqual([]);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  },
  25000,
);
