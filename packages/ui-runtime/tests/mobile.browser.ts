import { expect, test } from "bun:test";
import { join } from "node:path";
import { newProfile, root, start } from "../../../apps/core/tests/harness";
import { bridge } from "../../../apps/mobile/bridge";
import { desktopHarness, startRelay } from "./browser";

function nativeClient() {
  const worker = Bun.spawn(
    ["bun", join(import.meta.dir, "mobile-native.ts"), newProfile()],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const reader = worker.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let previous = Promise.resolve();
  async function exchange(request: string) {
    worker.stdin.write(`${request}\n`);
    await worker.stdin.flush();
    while (!buffer.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw Error("Native transport stopped");
      buffer += chunk.value;
    }
    const end = buffer.indexOf("\n");
    const result = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    return result;
  }
  return {
    worker,
    call(request: string) {
      const response = previous.then(() => exchange(request));
      previous = response.then(
        () => {},
        () => {},
      );
      return response;
    },
  };
}

test("Expo HTML pairs a client through the native transport and sends a turn to a desktop node", async () => {
  const { html } = await Bun.file(
    join(root, "apps/mobile/dist/workbench.json"),
  ).json();
  const { home, browser, connect, errors } = await desktopHarness();
  const relay = startRelay();
  const core = start();
  const native = nativeClient();
  try {
    const url = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    await core.useEchoFixture();
    await core.open("Mobile bridge");
    await core.call("network.create", { relayUrl: url, deviceId: "desktop" });
    const desktop = browser.pages()[0];
    await connect(desktop, core.call);
    const phone = await browser.newPage();
    phone.on("pageerror", (e) => errors.push(e.message));
    phone.setDefaultTimeout(9500);
    await phone.setViewportSize({ width: 390, height: 844 });
    const origin = "https://mobile.inf.invalid/";
    // Serve the exact packaged HTML at Expo's base URL without a dev server.
    await phone.route(origin, (route) =>
      route.fulfill({ contentType: "text/html", body: html }),
    );
    const dispatch = bridge(native);
    await phone.exposeFunction("infPost", dispatch);
    await phone.addInitScript(() => {
      const view = window as unknown as Window & {
        infPost: (
          message: string,
        ) => Promise<{ id: number; result?: unknown; error?: string }>;
      };
      view.ReactNativeWebView = {
        postMessage(message) {
          void view
            .infPost(message)
            .then((response) => view.__infReply?.(response));
        },
      };
    });
    await phone.goto(origin);
    const dialog = phone.getByRole("dialog", { name: "Devices" });
    await dialog.getByLabel("Invitation token").waitFor();
    expect(
      await dialog.getByRole("button", { name: "Use this computer" }).count(),
    ).toBe(0);
    expect(await dialog.getByText("Create network").count()).toBe(0);
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({ path: join(home, "mobile-join.png") });
    const { token } = await core.call("network.invite", {
      deviceId: "phone",
      role: "client",
    });
    await dialog.getByLabel("Invitation token").fill(token);
    await dialog.getByRole("button", { name: "Join", exact: true }).click();
    const fingerprint = await dialog.locator("code").innerText();
    await desktop.getByRole("button", { name: "Devices" }).click();
    expect(
      await desktop
        .getByRole("dialog", { name: "Devices" })
        .locator("code")
        .innerText(),
    ).toBe(fingerprint);
    await desktop
      .getByRole("checkbox", { name: "The fingerprints match" })
      .click();
    await desktop.getByRole("button", { name: "Approve pairing" }).click();
    await desktop.getByRole("button", { name: "Use phone" }).waitFor();
    expect(
      await desktop.getByRole("button", { name: "Use phone" }).isDisabled(),
    ).toBe(true);
    await desktop.getByRole("button", { name: "Close devices" }).click();
    await dialog.waitFor({ state: "hidden" });
    const message = phone.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await message.fill("Hello from mobile");
    await phone.getByRole("button", { name: "Send message" }).click();
    for (const page of [phone, desktop])
      await page
        .getByText("Echo: Hello from mobile", { exact: true })
        .waitFor();
    const snapshot = await core.call("state.snapshot");
    expect(
      snapshot.messages.map((item: { text: string }) => item.text),
    ).toEqual(["Hello from mobile", "Echo: Hello from mobile"]);
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({
        path: join(home, "mobile-chat.png"),
        animations: "disabled",
      });
    await phone.getByRole("button", { name: "Toggle sidebar" }).click();
    await phone.getByRole("button", { name: "Close sidebar" }).click();
    await phone.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = phone.getByRole("main", { name: "Settings" });
    await settings.getByLabel("Settings section").click();
    expect(await phone.getByRole("option", { name: "Secrets" }).count()).toBe(
      0,
    );
    await phone.getByRole("option", { name: "Jobs", exact: true }).click();
    await settings.getByRole("combobox", { name: "Worker" }).waitFor();
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({
        path: join(home, "mobile-jobs.png"),
        animations: "disabled",
      });
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Expo WebView bridge screenshots", home);
    await native.call(JSON.stringify({ method: "close", params: {} }));
  } finally {
    await browser.close();
    native.worker.kill();
    await native.worker.exited;
    await core.stop();
    relay.kill();
    await relay.exited;
  }
}, 45000);
