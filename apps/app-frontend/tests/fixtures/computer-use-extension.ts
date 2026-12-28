// Invoked by the opt-in Rust integration test. The browser has a fresh profile,
// one intercepted synthetic page and the unpacked production Inf extension.
import assert from "node:assert/strict";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

async function agent() {
  const lines = createInterface({ input: process.stdin })[
    Symbol.asyncIterator
  ]();
  const next = async () => {
    const { value } = await lines.next();
    assert.ok(value);
    return JSON.parse(value);
  };
  const send = (packet: object) =>
    console.log(JSON.stringify({ jsonrpc: "2.0", ...packet }));
  const init = await next();
  assert.equal(init.method, "initialize");
  send({
    id: init.id,
    result: { protocolVersion: 2, capabilities: { grammarVersions: [3, 3] } },
  });
  const thread = await next();
  assert.equal(thread.method, "thread/start");
  send({ id: thread.id, result: { providerThreadId: "synthetic" } });
  const turn = await next();
  assert.equal(turn.method, "turn/start");
  send({
    method: "thread/delta",
    params: { deltas: [{ kind: "turn.open", providerTurnId: "current" }] },
  });
  let id = 100;
  const call = async (tool: string, args: object, success = true) => {
    id++;
    send({
      id,
      method: "item/tool/call",
      params: {
        threadId: thread.params.threadId,
        providerThreadId: "synthetic",
        turnId: "current",
        tool,
        callId: String(id),
        arguments: args,
      },
    });
    const reply = await next();
    assert.equal(reply.id, id);
    assert.equal(reply.result.success, success);
    if (success) return JSON.parse(reply.result.contentItems[0].text);
  };
  const controls = async () => {
    const { controls } = await call("inf_tab_read", {});
    assert.deepEqual(
      controls.map((row: { label: string }) => row.label),
      ["FixtureButton", "Note"],
    );
    assert.ok(!JSON.stringify(controls).includes("private-value"));
    return controls;
  };
  await call("inf_tab_click", { control: (await controls())[0].id });
  const replace = process.argv[3] === "replace";
  if (replace) {
    const field = (await controls())[1];
    const entry = { control: field.id, text: "reviewed" };
    await call("inf_tab_fill", entry, false);
    // Reusing the declined handle must not even open another review.
    await call("inf_tab_fill", entry, false);
  }
  await call(
    "inf_tab_fill",
    { control: (await controls())[1].id, text: "reviewed" },
    !replace,
  );
  if (!replace) {
    await call("inf_tab_scroll", { direction: "down" });
    // This call is pending when the user leaves the shared document.
    await call("inf_tab_read", {}, false);
  }
  send({
    method: "thread/delta",
    params: {
      deltas: [
        { kind: "item.textDelta", channel: "agentMessage", text: "done" },
        { kind: "turn.boundary", status: "completed" },
      ],
    },
  });
}

async function browser() {
  const executablePath = process.env.INF_COMPUTER_USE_TEST_CHROMIUM;
  assert.ok(executablePath);
  const input = createInterface({ input: process.stdin })[
    Symbol.asyncIterator
  ]();
  const code = (await input.next()).value;
  assert.ok(code);
  assert.ok(/^\d{4,5}:[0-9a-f]{32}$/.test(code));
  const extension = join(
    import.meta.dir,
    "../../../../plugins/computer-use/extension",
  );
  const context = await chromium.launchPersistentContext(
    join(process.cwd(), "profile"),
    {
      executablePath,
      headless: true,
      chromiumSandbox: true,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--disable-background-networking",
        "--no-first-run",
        "--disable-sync",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    },
  );
  try {
    context.setDefaultTimeout(7000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).hostname;
    const page = context.pages()[0] ?? (await context.newPage());
    const url = "https://fixture.invalid/";
    await page.route("**/*", (route) =>
      route.request().url() === url
        ? route.fulfill({
            contentType: "text/html",
            body: `<body style="height:3000px">
              <button type="button" onclick="this.dataset.pressed=1">FixtureButton</button>
              <input placeholder="Note">
              <input type="password" value="private-value">
              <button hidden>Hidden</button>
              <form id="private"><input type="password"><button type="button">Private</button></form>
              <button form="private" type="button">Outside</button>
              <form id="login"><input placeholder="Account"></form>
              <input type="password" form="login">
              <div role="dialog"><input placeholder="Dialog"><button>Confirm</button></div>
              <input value="private-value"><input autocomplete="one-time-code" placeholder="Code">
            </body>`,
          })
        : route.abort(),
    );
    await page.goto(url);
    const app = context.browser();
    assert.ok(app);
    const cdp = await app.newBrowserCDPSession();
    const targets = await cdp.send("Target.getTargets", {
      filter: [{ type: "tab" }],
    });
    const tab = targets.targetInfos.find((t) => t.url === url);
    assert.ok(tab);
    await cdp.send("Extensions.triggerAction", { id, targetId: tab.targetId });
    const deadline = Date.now() + 5000;
    while (true) {
      assert.ok(Date.now() < deadline, "Extension popup did not become ready");
      const popup = (await cdp.send("Target.getTargets")).targetInfos.find(
        (t) => t.url === `chrome-extension://${id}/popup.html`,
      );
      if (!popup) {
        await Bun.sleep(50);
        continue;
      }
      const { sessionId } = await cdp.send("Target.attachToTarget", {
        targetId: popup.targetId,
        flatten: false,
      });
      const sent = new Promise<boolean>((resolve, reject) => {
        cdp.on("Target.receivedMessageFromTarget", (event) => {
          if (event.sessionId !== sessionId) return;
          const data = JSON.parse(event.message);
          if (data.id !== 1) return;
          if (data.error || data.result?.exceptionDetails)
            reject(Error("Popup input failed"));
          else resolve(data.result?.result?.value === true);
        });
      });
      // Only the known extension popup receives this synthetic single-use code.
      const submit = async (code: string) => {
        const form = document.querySelector("form");
        const input = document.querySelector("input");
        if (!form || !input || form.hidden) return false;
        input.value = code;
        form.requestSubmit();
        return true;
      };
      await cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            expression: `(${submit.toString()})(${JSON.stringify(code)})`,
            returnByValue: true,
            awaitPromise: true,
          },
        }),
      });
      if (await sent) break;
      await cdp.send("Target.detachFromTarget", { sessionId });
      await Bun.sleep(50);
    }
    const event = (await input.next()).value;
    if (event === "replace") {
      // Same document, position, role and label, but a different control.
      const field = page.locator("input").first();
      await field.evaluate((el) => el.replaceWith(el.cloneNode(true)));
      console.log("changed");
      assert.equal((await input.next()).value, "stop");
      assert.equal(await field.inputValue(), "");
      return;
    }
    await page.waitForFunction(
      () =>
        document.querySelector("button")?.dataset.pressed === "1" &&
        document.querySelector("input")?.value === "reviewed" &&
        scrollY > 0,
    );
    assert.equal(
      await page.locator("input[type=password]").first().inputValue(),
      "private-value",
    );
    if (event === "switch") {
      const other = await context.newPage();
      await other.bringToFront();
      await page.bringToFront();
    } else {
      assert.equal(event, "navigate");
      await page.reload();
    }
    // Keep the worker alive to prove that leaving the document revokes the
    // outstanding ticket even when the user has switched back to that tab.
    assert.equal((await input.next()).value, "stop");
  } finally {
    await context.close();
  }
}

if (process.argv[2] === "agent") await agent();
else await browser();
