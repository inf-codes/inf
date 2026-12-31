import { expect, test } from "bun:test";
import { join } from "node:path";
import jsQR from "jsqr";
import type { Page } from "playwright-core";
import { newProfile, root, start } from "../../../apps/core/tests/harness";
import { createClient, invitation } from "../../../apps/mobile/bridge";
import { pairingEmoji } from "../../transport/pairing";
import { desktopHarness, startRelay } from "./browser";

// Decode the displayed SVG independently of the QR encoder, without ever
// writing an invitation to a screenshot, the test output or a remote service.
async function scan(page: Page) {
  const qr = page.getByRole("img", { name: "QR code for phone", exact: true });
  await qr.waitFor();
  const { bytes, size } = await qr.evaluate(async (element) => {
    const svg = element.cloneNode(true) as SVGSVGElement;
    const size = svg.viewBox.baseVal.width * 4;
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    const image = new Image();
    image.src =
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Missing 2D context");
    ctx.drawImage(image, 0, 0);
    const rgba = ctx.getImageData(0, 0, size, size).data;
    let binary = "";
    for (let i = 0; i < rgba.length; i += 8192)
      binary += String.fromCharCode(...rgba.subarray(i, i + 8192));
    return { bytes: btoa(binary), size };
  });
  const result = jsQR(
    new Uint8ClampedArray(Buffer.from(bytes, "base64")),
    size,
    size,
  );
  const token = invitation(result?.data ?? "");
  if (!token?.startsWith("inf-pair-v1."))
    throw Error("Unable to scan the phone QR");
  return token;
}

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

test("Scan the desktop QR, approve a native Expo client, and send a turn through the relay", async () => {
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
    const desktop = browser.pages()[0];
    await connect(desktop, async (method, params) => {
      if (method === "network.create") {
        // Leave the desktop defaults untouched, redirect only in the harness.
        expect(params).toEqual({ deviceId: "desktop" });
        return core.call(method, { ...params, relayUrl: url });
      }
      return core.call(method, params);
    });
    const client = createClient(native);
    await client.open();
    expect(client.snapshot().phase).toBe("idle");
    await desktop.getByRole("button", { name: "Devices", exact: true }).click();
    await desktop.getByRole("button", { name: "Connect phone" }).click();
    const { fingerprint } = await client.join(await scan(desktop));
    expect(client.snapshot().phase).toBe("pending");
    const pairing = desktop.getByRole("dialog", { name: "Connect phone" });
    expect(await pairing.locator("[data-pairing-emoji]").innerText()).toBe(
      pairingEmoji(fingerprint) as string,
    );
    await pairing.getByText("Full fingerprint").click();
    expect(await pairing.locator("code").innerText()).toBe(fingerprint);
    const approve = pairing.getByRole("button", { name: "Approve pairing" });
    expect(await approve.isDisabled()).toBe(true);
    await pairing.getByRole("checkbox", { name: "The emoji match" }).click();
    await approve.click();
    await pairing.waitFor({ state: "hidden" });
    await desktop.getByText("phone", { exact: true }).waitFor();
    expect(
      await desktop
        .getByRole("button", {
          name: "Use phone",
          exact: true,
        })
        .count(),
    ).toBe(0);
    await desktop
      .getByRole("button", { name: "Manage phone", exact: true })
      .waitFor();
    for (let i = 0; i < 100 && client.snapshot().phase === "pending"; i++)
      await Bun.sleep(50);
    expect(client.snapshot()).toEqual({
      phase: "connected",
      deviceId: "phone",
    });
    await desktop.getByRole("button", { name: "Connect phone" }).click();
    await desktop.getByRole("img", { name: "QR code for phone-2" }).waitFor();
    await desktop.keyboard.press("Escape");
    await pairing.waitFor({ state: "hidden" });
    // The same name is available only if closing cancelled the unused invite.
    await desktop.getByRole("button", { name: "Connect phone" }).click();
    await desktop.getByRole("img", { name: "QR code for phone-2" }).waitFor();
    await desktop.keyboard.press("Escape");
    await pairing.waitFor({ state: "hidden" });
    await desktop.getByRole("button", { name: "Close settings" }).click();
    const phone = await browser.newPage();
    phone.on("pageerror", (e) => errors.push(e.message));
    phone.setDefaultTimeout(9500);
    await phone.setViewportSize({ width: 390, height: 844 });
    const origin = "https://mobile.inf.invalid/";
    // Serve the exact packaged HTML at Expo's base URL without a dev server.
    await phone.route(origin, (route) =>
      route.fulfill({ contentType: "text/html", body: html }),
    );
    await phone.exposeFunction("infPost", client.send);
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
    await phone.getByRole("button", { name: "Devices", exact: true }).click();
    const settings = phone.getByRole("main", { name: "Settings" });
    await settings.getByRole("heading", { name: "This phone" }).waitFor();
    await settings.getByText("phone", { exact: true }).waitFor();
    await settings.getByRole("button", { name: "Manage desktop" }).click();
    await phone.getByRole("menuitem", { name: "Check connection" }).click();
    await settings.getByText(/^\d+ ms$/).waitFor();
    expect(
      await settings.getByRole("button", { name: "Connect phone" }).count(),
    ).toBe(0);
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({
        path: join(home, "mobile-devices.png"),
        animations: "disabled",
      });
    await phone.getByRole("button", { name: "Settings", exact: true }).click();
    await settings.getByLabel("Settings section").click();
    expect(await phone.getByRole("option", { name: "Secrets" }).count()).toBe(
      0,
    );
    expect(
      await phone.getByRole("option", { name: "Jobs", exact: true }).count(),
    ).toBe(0);
    await phone.getByRole("option", { name: "General", exact: true }).click();
    await phone
      .getByRole("button", { name: "Close settings", exact: true })
      .click();
    await phone
      .getByRole("button", { name: "Automations", exact: true })
      .click();
    await phone.getByRole("button", { name: "Jobs", exact: true }).click();
    await phone.getByRole("combobox", { name: "Worker" }).waitFor();
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({
        path: join(home, "mobile-jobs.png"),
        animations: "disabled",
      });
    await desktop.getByRole("button", { name: "Devices", exact: true }).click();
    await desktop
      .getByRole("button", { name: "Manage phone", exact: true })
      .click();
    await desktop.getByRole("menuitem", { name: "Revoke access" }).click();
    await desktop
      .getByRole("button", { name: "Revoke access", exact: true })
      .click();
    await desktop
      .getByRole("button", { name: "Manage phone", exact: true })
      .waitFor({ state: "hidden" });
    await expect
      .poll(async () => {
        const { result } = await client.send(
          JSON.stringify({ id: 1, method: "network.list", params: {} }),
        );
        return (result as { peers: { online: boolean }[] }).peers.some(
          (p) => p.online,
        );
      })
      .toBe(false);
    await phone.reload();
    const devices = phone.getByRole("dialog", { name: "Devices" });
    await devices.getByText("Offline", { exact: true }).waitFor();
    const reconnect = devices.getByRole("button", { name: "Connect computer" });
    await reconnect.waitFor();
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({
        path: join(home, "mobile-reconnect.png"),
        animations: "disabled",
      });
    await reconnect.click();
    await expect.poll(() => client.snapshot().phase).toBe("idle");
    expect(client.reconnecting()).toBe(true);
    await desktop.getByRole("button", { name: "Connect phone" }).click();
    const replacement = await client.join(await scan(desktop));
    expect(replacement.fingerprint).not.toBe(fingerprint);
    expect(await pairing.locator("[data-pairing-emoji]").innerText()).toBe(
      pairingEmoji(replacement.fingerprint) as string,
    );
    await pairing.getByRole("checkbox", { name: "The emoji match" }).click();
    await approve.click();
    await expect.poll(() => client.snapshot().phase).toBe("connected");
    await phone.reload();
    await phone.getByText("Echo: Hello from mobile", { exact: true }).waitFor();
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
}, 60000);
