import { expect, test } from "bun:test";
import { constants, copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  credentials,
  dotsHost,
  oauth,
} from "../../../apps/core/tests/dots-fixture";
import { desktopHarness } from "./browser";
import { testMCP, unavailableMCP } from "./dots-mcp";
import { mobileHarness } from "./mobile-harness";

test.skipIf(process.platform === "win32")(
  "Dots connects from Settings, then reconnects with one click and no credentials in plugin RPCs",
  async () => {
    const { browser, connect, errors } = await desktopHarness();
    const { core, requests, confirm } = await dotsHost();
    const page = browser.pages()[0];
    await unavailableMCP(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const capture = async (label: string) => {
      if (Bun.env.INF_DOTS_CAPTURE)
        await page.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, `${label}.png`),
          animations: "disabled",
        });
    };
    const writes: string[] = [];
    const calls: string[] = [];
    let leaked = false;
    try {
      await connect(page, async (method, params) => {
        const rpc = params as { plugin: string; method: string; key: string };
        if (method === "secrets.set") writes.push(rpc.key);
        else if (JSON.stringify(params).includes(credentials.access))
          leaked = true;
        if (method === "plugin.call" && rpc.plugin === "inf.dots")
          calls.push(rpc.method);
        const result = await core.call(method, params);
        const wire = JSON.stringify([params, result]);
        if (
          [
            oauth.access,
            oauth.refresh,
            credentials.account,
            credentials.user,
          ].some((value) => wire.includes(value))
        )
          leaked = true;
        return result;
      });
      await button("Settings").click();
      await button("Dots").click();
      const start = button("Sign in with ChatGPT");
      await start.waitFor();
      expect(
        await page
          .getByText(/inf-dots|mkdir|bun build|dots\.json|Restart Inf/)
          .count(),
      ).toBe(0);
      expect(await requests()).toEqual([]);
      await capture("start");
      await start.focus();
      await page.keyboard.press("Enter");
      const pending = page.getByText(
        "Check your browser to finish signing in.",
        { exact: true },
      );
      await pending.waitFor();
      await capture("waiting");
      expect(await page.getByLabel("Service URL").count()).toBe(0);
      expect(await page.locator("input[type=password]").count()).toBe(0);
      expect(await requests()).toEqual([]);
      await page.setViewportSize({ width: 320, height: 740 });
      await capture("narrow");
      expect(
        await pending.evaluate((el) => {
          const row = el.closest(".ui-row");
          return (
            row &&
            row.scrollWidth <= row.clientWidth &&
            row.getBoundingClientRect().right <= innerWidth
          );
        }),
      ).toBe(true);
      await button("Use a device code").click();
      await page.getByText("TEST-CODE", { exact: true }).waitFor();
      await capture("device");
      await button("Cancel").click();
      await start.waitFor();
      expect(await requests()).toEqual([]);
      expect((await core.plugin("inf.dots", "status")).token).toBe(false);
      await page.setViewportSize({ width: 1200, height: 800 });
      await start.click();
      await pending.waitFor();
      await confirm();
      await button("Refresh directory").waitFor();
      expect(await requests()).toHaveLength(2);
      expect(writes).toEqual([]);
      expect(leaked).toBe(false);
      const visible = await page.evaluate(() =>
        JSON.stringify([
          localStorage,
          sessionStorage,
          document.body.textContent,
        ]),
      );
      for (const token of [
        oauth.access,
        oauth.refresh,
        credentials.account,
        credentials.user,
        "TEST-CODE",
      ])
        expect(visible).not.toContain(token);
      const choice = page.getByLabel("Default Dot", { exact: true });
      await choice.getByText("Robin").waitFor();
      const frog = button("Chat with Robin").locator("svg");
      await frog.locator('[fill="#94cd4b"]').waitFor();
      expect(await frog.locator('rect[rx="4"]').count()).toBe(1);
      await capture("connected");
      expect(await button("Save default").count()).toBe(0);
      await choice.click();
      await page.getByRole("option", { name: "Kai" }).click();
      const choiceBox = await choice.boundingBox();
      const saveBox = await button("Save default").boundingBox();
      if (!choiceBox || !saveBox) throw Error("Missing Dots controls");
      expect(saveBox.y).toBe(choiceBox.y);
      expect(saveBox.height).toBe(choiceBox.height);
      await button("Save default").click();
      await expect
        .poll(async () => (await core.plugin("inf.dots", "status")).selected)
        .toBe("two");
      await button("Refresh directory").click();
      await expect.poll(async () => (await requests()).length).toBe(4);
      await choice.getByText("Kai").waitFor();
      const heart = button("Chat with Kai").locator("svg");
      await heart.locator('[fill="#da68a5"]').waitFor();
      expect(await heart.locator('rect[rx="4"]').count()).toBe(0);
      expect(await heart.locator("circle[stroke]").count()).toBe(2);
      expect(await heart.locator('[fill="#94cd4b"]').count()).toBe(0);
      await button("Disconnect").click();
      await button("Connect Dots").waitFor();
      await button("Appearance").click();
      await button("Dark").click();
      await button("General").click();
      await page.locator("#interface-language").click();
      await page.getByRole("option", { name: "Русский", exact: true }).click();
      await page.locator('html[lang="ru"]').waitFor();
      await button("Dots").click();
      const reconnect = button("Подключить Dots");
      await reconnect.waitFor();
      await capture("ru");
      calls.length = 0;
      await reconnect.click();
      await button("Обновить список").waitFor();
      expect(
        calls.filter((method) => method !== "status" && method !== "catalog"),
      ).toEqual(["refresh"]);
      expect(writes).toEqual([]);
      expect((await requests()).every((line) => line.startsWith("GET "))).toBe(
        true,
      );
      expect((await core.plugin("inf.dots", "status")).selected).toBe("one");
      await capture("ru-connected");
      expect(errors).toEqual([]);
    } catch (error) {
      await capture("failure");
      throw error;
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  60000,
);

test.skipIf(process.platform === "win32")(
  "a paired phone can connect with host credentials but cannot enter or receive them",
  async () => {
    const { browser, page, errors, connect } = await mobileHarness();
    const { core, requests } = await dotsHost();
    await unavailableMCP(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const secretCalls: string[] = [];
    let exposed = false;
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await connect(async (method, args) => {
        if (method === "network.list")
          return {
            mobile: true,
            configured: true,
            deviceId: "phone",
            peers: [{ deviceId: "desktop", role: "node", online: true }],
          };
        if (method.startsWith("secrets.")) secretCalls.push(method);
        if (method !== "network.call") throw Error(method);
        const call = args as { peer: string; method: string; params: object };
        if (call.peer !== "desktop") throw Error("Wrong host");
        if (call.method.startsWith("secrets.")) secretCalls.push(call.method);
        const reply = await core.call(call.method, call.params);
        if (JSON.stringify([args, reply]).includes(credentials.access))
          exposed = true;
        return reply;
      });
      // Wait until the bridge has switched from the local offline shell to the host.
      await page.getByText("desktop", { exact: true }).first().waitFor();
      await button("Settings").tap();
      await page
        .getByLabel("Settings section", { exact: true })
        .filter({ visible: true })
        .last()
        .tap();
      await page.getByRole("option", { name: "Dots", exact: true }).tap();
      await button("Connect Dots").tap();
      await page
        .getByText(/Sign in to ChatGPT in Settings → Dots on the host computer/)
        .waitFor();
      expect(await page.locator("input[type=password]").count()).toBe(0);
      expect(await requests()).toEqual([]);
      await core.call("secrets.set", {
        set: "dots",
        key: "account",
        expectedRevision: 0,
        value: JSON.stringify(credentials),
      });
      // Completing setup on the host should wake the already open page.
      await core.plugin("inf.dots", "refresh", {
        expectedRevision: 0,
        secretRevision: 1,
        connect: true,
      });
      await button("Refresh directory").waitFor();
      expect(await requests()).toHaveLength(2);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const [open, refresh, choice, disconnect] = await Promise.all([
          button("Open chat").boundingBox(),
          button("Refresh directory").boundingBox(),
          page.getByLabel("Default Dot", { exact: true }).boundingBox(),
          button("Disconnect").boundingBox(),
        ]);
        if (!open || !refresh || !choice || !disconnect)
          throw Error("Missing mobile account controls");
        expect([
          open.height,
          refresh.height,
          choice.height,
          disconnect.height,
        ]).toEqual([36, 36, 36, 36]);
        expect(open.y).toBe(refresh.y);
        expect(open.x).toBe(choice.x);
        expect(refresh.x + refresh.width).toBeCloseTo(
          choice.x + choice.width,
          0,
        );
        expect(disconnect.x).toBe(choice.x);
        expect(disconnect.width).toBe(choice.width);
        expect(await page.locator(".dots-launch").isVisible()).toBe(false);
        expect(
          await button("Disconnect").evaluate((action) => {
            const rect = action.getBoundingClientRect();
            return [rect.top - 3, rect.bottom + 3].every(
              (y) =>
                document.elementFromPoint(rect.x + rect.width / 2, y) ===
                action,
            );
          }),
        ).toBe(true);
        if (Bun.env.INF_DOTS_CAPTURE)
          await page.screenshot({
            path: join(Bun.env.INF_DOTS_CAPTURE, `phone-${width}.png`),
            animations: "disabled",
          });
      }
      await button("Disconnect").tap();
      await button("Connect Dots").tap();
      await button("Refresh directory").waitFor();
      expect(await requests()).toHaveLength(4);
      expect(exposed).toBe(false);
      expect(secretCalls).toEqual([]);
      expect(errors).toEqual([]);
    } catch (error) {
      if (Bun.env.INF_DOTS_CAPTURE)
        await page.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, "phone-error.png"),
          animations: "disabled",
        });
      throw error;
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);

declare global {
  interface Window {
    testDotMic?: MediaStreamTrack;
    testDotAudio?: MediaStreamTrack;
    silentDotReply: () => MediaStreamTrack;
    testDotPeer?: RTCPeerConnection;
    testDotCaller?: RTCPeerConnection;
    testDotChannel?: RTCDataChannel;
    playTestSpeech?: (data: string) => Promise<void>;
    silentDotTest?: boolean;
    testDotEvents: {
      type: string;
      event_id?: string;
      session?: { tools: unknown[] };
      item?: { output: string };
    }[];
    denyDotMic?: boolean;
  }
}

for (const native of [true, false])
  test.skipIf(process.platform === "win32")(
    native
      ? "native MCP uses the ChatGPT button, OAuth and real Inf tools during a silent WebRTC call without a transcript POST"
      : "the floating Dot bridges a finalized voice request to one Personal chat and message without a physical mic or external service",
    async () => {
      const webkit = Bun.env.INF_DOTS_WEBKIT === "1";
      const { browser, connect, errors } = await desktopHarness(
        webkit ? "webkit" : "chrome",
      );
      const page = browser.pages()[0];
      const { core, home, requests } = await dotsHost();
      const mcp = native ? await testMCP(page, home) : undefined;
      if (!mcp) await unavailableMCP(page);
      const attachment = Promise.withResolvers<void>();
      const speechCalls: string[] = [];
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const capture = async (label: string) => {
        if (Bun.env.INF_DOTS_CAPTURE)
          await page.screenshot({
            path: join(Bun.env.INF_DOTS_CAPTURE, `${label}.png`),
            animations: "disabled",
          });
      };
      try {
        await core.call("secrets.set", {
          set: "dots",
          key: "account",
          expectedRevision: 0,
          value: JSON.stringify(oauth),
        });
        await core.plugin("inf.dots", "refresh", {
          expectedRevision: 0,
          secretRevision: 1,
          connect: true,
        });
        const before = await core.call("state.snapshot");
        await page.addInitScript((loopback) => {
          // Never use the host's speakers or microphone, even on WebKit where
          // a background browser can play Web Audio. Keep only in-memory nodes.
          Object.defineProperty(AudioContext.prototype, "destination", {
            get() {
              throw Error("No speaker in Dots tests");
            },
          });
          Object.defineProperty(AudioContext.prototype, "createOscillator", {
            value: () => {
              throw new DOMException(
                "Test audio output disabled",
                "NotSupportedError",
              );
            },
          });
          const connect = AudioNode.prototype.connect;
          Object.defineProperty(AudioNode.prototype, "connect", {
            value(this: AudioNode, ...args: unknown[]) {
              if (args[0] instanceof AudioDestinationNode)
                throw Error("Physical audio output forbidden in Dots tests");
              return Reflect.apply(connect, this, args);
            },
          });
          Object.defineProperty(HTMLMediaElement.prototype, "play", {
            value(this: HTMLMediaElement) {
              this.muted = true;
              if (this.srcObject instanceof MediaStream)
                window.testDotAudio = this.srcObject.getAudioTracks()[0];
              return Promise.resolve();
            },
          });
          window.denyDotMic = true;
          const audio = new AudioContext();
          // Use the same resumed context as the simulated microphone so the
          // receiver gets real RTP frames, even when the audio is silent.
          window.silentDotReply = () => {
            const destination = audio.createMediaStreamDestination();
            const source = audio.createBufferSource();
            source.buffer = audio.createBuffer(1, 960, audio.sampleRate);
            source.loop = true;
            source.connect(destination);
            source.start();
            return destination.stream.getAudioTracks()[0];
          };
          Object.defineProperty(navigator, "mediaDevices", { value: {} });
          Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
            value: async (options: MediaStreamConstraints) => {
              if (
                window.denyDotMic ||
                !options.audio ||
                options.video !== false
              )
                throw new DOMException("Test microphone", "NotAllowedError");
              await audio.resume();
              const destination = audio.createMediaStreamDestination();
              window.playTestSpeech = async (data) => {
                const source = audio.createBufferSource();
                source.buffer = await audio.decodeAudioData(
                  Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
                );
                source.connect(destination);
                source.start();
              };
              const input = destination.stream;
              window.testDotMic = input.getAudioTracks()[0];
              return input;
            },
          });
          if (loopback) {
            // WebKit's two synthetic peers need bundled audio and data on
            // loopback. Keep this workaround entirely in the test window.
            const Peer = window.RTCPeerConnection;
            window.RTCPeerConnection = class extends Peer {
              constructor(config?: RTCConfiguration) {
                super({ ...config, bundlePolicy: "max-bundle" });
                if (!config) window.testDotCaller = this;
              }
            };
          }
          window.silentDotTest = true;
        }, webkit);
        await connect(page, async (method, params) => {
          if (method === "voice.models" || method === "voice.transcribeLocal")
            speechCalls.push(method);
          const rpc = params as {
            plugin: string;
            method: string;
            params: { action?: string; offer?: string };
          };
          const voice =
            method === "plugin.call" &&
            rpc.plugin === "inf.dots" &&
            rpc.method === "voice";
          if (voice && rpc.params.action === "attach") {
            // Media can be flowing while the companion still awaits a reply.
            const result = await core.call(method, params);
            await attachment.promise;
            return result;
          }
          if (voice && rpc.params.action === "start") {
            const answer = await page.evaluate(async (sdp) => {
              const pc = new RTCPeerConnection({ iceServers: [] });
              window.testDotPeer = pc;
              pc.ondatachannel = (event) => {
                window.testDotChannel = event.channel;
                window.testDotEvents = [];
                event.channel.onmessage = (message) =>
                  window.testDotEvents.push(JSON.parse(message.data));
              };
              const caller = window.testDotCaller;
              // Neither in-page peer can resolve the other's mDNS hostname
              // without a physical microphone. Exchange only local candidates.
              const loopback = (description?: string) =>
                caller
                  ? description?.replace(/[A-Za-z0-9-]+[.]local/g, "127.0.0.1")
                  : description;
              if (caller && caller.iceGatheringState !== "complete") {
                await new Promise<void>((resolve) => {
                  caller.onicegatheringstatechange = () => {
                    if (caller.iceGatheringState === "complete") resolve();
                  };
                  window.setTimeout(resolve, 2000);
                });
              }
              await pc.setRemoteDescription({
                type: "offer",
                sdp: loopback(caller?.localDescription?.sdp ?? sdp),
              });
              pc.addTrack(window.silentDotReply());
              await pc.setLocalDescription(await pc.createAnswer());
              if (pc.iceGatheringState !== "complete")
                await new Promise<void>((resolve) => {
                  pc.onicegatheringstatechange = () => {
                    if (pc.iceGatheringState === "complete") resolve();
                  };
                });
              return loopback(pc.localDescription?.sdp);
            }, rpc.params.offer);
            if (!answer) throw Error("Missing test answer");
            await Bun.write(join(home, "answer.sdp"), answer);
          }
          return core.call(method, params);
        });
        const launcher = button("Chat with Robin");
        await launcher.waitFor();
        expect(await page.evaluate(() => window.silentDotTest)).toBe(true);
        await capture("float");
        expect(await requests()).toHaveLength(2);
        const rect = await launcher.boundingBox();
        if (!rect) throw Error("Launcher unavailable");
        await page.mouse.move(rect.x + 20, rect.y + 20);
        await page.mouse.down();
        await page.mouse.move(rect.x - 110, rect.y - 100, { steps: 8 });
        await page.mouse.up();
        await expect
          .poll(async () => (await launcher.boundingBox())?.x)
          .toBeLessThan(rect.x - 100);
        expect(await page.getByRole("dialog", { name: "Robin" }).count()).toBe(
          0,
        );
        await launcher.click();
        await page.getByText("Start a conversation with Robin.").waitFor();
        await capture("empty-room");
        const panel = page.getByRole("dialog", { name: "Robin" });
        const handle = button("Resize chat");
        const initial = await panel.boundingBox();
        const grip = await handle.boundingBox();
        if (!initial || !grip) throw Error("Missing resizable panel");
        const moveWindow = async (x: number, y: number) => {
          const title = await panel.getByRole("heading").boundingBox();
          if (!title) throw Error("Missing draggable title");
          await page.mouse.move(title.x + 15, title.y + 8);
          await page.mouse.down();
          await page.mouse.move(title.x + 15 + x, title.y + 8 + y, {
            steps: 10,
          });
          await page.mouse.up();
        };
        await moveWindow(-120, 95);
        await expect
          .poll(() => panel.boundingBox())
          .toEqual({ ...initial, x: initial.x - 120, y: initial.y + 95 });
        await moveWindow(120, -95);
        await expect.poll(() => panel.boundingBox()).toEqual(initial);
        await page.mouse.move(grip.x + 12, grip.y + 12);
        await page.mouse.down();
        await page.mouse.move(grip.x - 148, grip.y + 72, { steps: 10 });
        await page.mouse.up();
        await expect
          .poll(() => panel.boundingBox())
          .toEqual({
            x: initial.x - 160,
            y: initial.y + 60,
            width: initial.width + 160,
            height: initial.height - 60,
          });
        await handle.press("ArrowRight");
        await expect
          .poll(async () => (await panel.boundingBox())?.width)
          .toBe(initial.width + 148);
        const resized = await panel.boundingBox();
        await button("Minimize chat").click();
        await launcher.click();
        await expect.poll(() => panel.boundingBox()).toEqual(resized);
        await capture("resized");
        expect(await page.evaluate(() => window.testDotMic === undefined)).toBe(
          true,
        );
        const prompt = page.getByRole("textbox", { name: "Message Robin" });
        await prompt.fill("Are you there?");
        await prompt.press("Enter");
        await page.getByText("Ready.", { exact: true }).waitFor();
        await capture("chat");
        expect(
          (await requests()).filter((x) => x.startsWith("POST ")),
        ).toHaveLength(1);
        const after = await core.call("state.snapshot");
        for (const field of ["chats", "turns", "messages"])
          expect(after[field]).toEqual(before[field]);
        const callDot = async () => {
          expect(await page.evaluate(() => window.silentDotTest)).toBe(true);
          await button("Call Dot").click();
        };
        // Programmatic clicks, including accidental UI effects, cannot dial.
        await button("Call Dot").evaluate((node) =>
          (node as HTMLButtonElement).click(),
        );
        expect(await button("Call Dot").isVisible()).toBe(true);
        expect(
          await page.getByText(/Allow microphone access for Inf/).count(),
        ).toBe(0);
        await callDot();
        await page.getByText(/Allow microphone access for Inf/).waitFor();
        expect((await requests()).some((x) => x.includes("/voice/"))).toBe(
          false,
        );
        await button("Dismiss").click();
        await page.evaluate(() => {
          window.denyDotMic = false;
        });
        await callDot();
        await expect
          .poll(
            () => page.evaluate(() => window.testDotPeer?.connectionState),
            {
              timeout: 12000,
            },
          )
          .toBe("connected");
        await launcher.waitFor();
        expect(await panel.count()).toBe(0);
        await expect
          .poll(() => page.evaluate(() => window.testDotChannel?.readyState))
          .toBe("open");
        await expect
          .poll(async () =>
            (await requests()).some((x) => x.endsWith("/attach")),
          )
          .toBe(true);
        const timer = launcher.locator(".dots-timer");
        await expect
          .poll(() => page.evaluate(() => window.testDotAudio?.muted), {
            timeout: 5000,
          })
          .toBe(false);
        await expect
          .poll(() => timer.textContent(), { timeout: 5000 })
          .toMatch(/^00:(0[1-9]|[1-5]\d)$/);
        expect(
          await page.locator('.dots-active[data-dialing="true"]').count(),
        ).toBe(0);
        await capture("in-call");
        attachment.resolve();
        await button("Mute microphone").click();
        await expect
          .poll(() => timer.textContent())
          .toMatch(/^Muted · 00:(0[1-9]|[1-5]\d)$/);
        expect(await page.evaluate(() => window.testDotMic?.enabled)).toBe(
          false,
        );
        await launcher.click();
        await panel.waitFor();
        await expect.poll(() => panel.boundingBox()).toEqual(resized);
        await capture("chat-during-call");
        await button("Minimize chat").click();
        await launcher.waitFor();
        await capture("minimized-call");
        await button("Unmute microphone").click();
        expect(await page.evaluate(() => window.testDotMic?.enabled)).toBe(
          true,
        );
        await button("End call").click();
        expect(await page.evaluate(() => window.testDotMic?.readyState)).toBe(
          "ended",
        );
        await expect
          .poll(
            async () =>
              (await requests()).filter((x) => x.endsWith("/stop")).length,
          )
          .toBe(1);
        await page.setViewportSize({ width: 320, height: 680 });
        await launcher.click();
        await prompt.waitFor();
        await capture("small-room");
        const content = await page
          .getByRole("dialog", { name: "Robin" })
          .boundingBox();
        expect(
          content &&
            content.x >= 0 &&
            content.y >= 0 &&
            content.x + content.width <= 320 &&
            content.y + content.height <= 680,
        ).toBe(true);
        await page.setViewportSize({ width: 1200, height: 800 });
        await expect.poll(() => panel.boundingBox()).toEqual(resized);
        await handle.dblclick();
        await expect.poll(() => panel.boundingBox()).toEqual(initial);
        await prompt.fill("Not sent");
        await prompt.press("Escape");
        await launcher.click();
        expect(await prompt.inputValue()).toBe("Not sent");
        await button("Minimize chat").click();
        await button("Settings").click();
        await button("Dots").click();
        await button("Allow full access").click();
        await button("Revoke access").waitFor();
        if (mcp) {
          await button("Connect ChatGPT").waitFor();
          await capture("native-settings");
          await button("Connect ChatGPT").click();
          await page.getByText(/^In ChatGPT, open Plugins/).waitFor();
          expect(
            await page
              .getByText("Private connection code", { exact: true })
              .isVisible(),
          ).toBe(true);
          expect(
            (await mcp.rpc("tools/list")).tools.map(
              (tool: { name: string }) => tool.name,
            ),
          ).toEqual(["search", "read", "run"]);
          await mcp.approve();
          await page.getByText(/^Connected\. Inf does not post/).waitFor();
          await capture("native-connected");
        }
        await launcher.click();
        await panel.getByText("Orchestrator", { exact: true }).waitFor();

        await core.useEchoFixture();
        if (mcp) {
          const online = page.getByText(/^Connected\. Inf does not post/);
          const snapshot = () => core.call("state.snapshot");
          const posts = async () =>
            (await requests()).filter(
              (x) => x.startsWith("POST ") && x.endsWith("/messages"),
            ).length;
          // Normal messages stay normal even when the MCP grant is active.
          const typed = "Just a normal text";
          await prompt.fill(typed);
          await prompt.press("Enter");
          await expect
            .poll(
              async () =>
                (await Bun.file(join(home, "receipt.json")).json()).at(-2)
                  ?.content?.text,
            )
            .toBe(typed);
          const beforePosts = await posts();
          const init = await mcp.rpc("initialize", {
            protocolVersion: "2025-11-25",
          });
          expect(init.instructions).toContain("voice call");
          const listed = await mcp.rpc("tools/list");
          expect(
            listed.tools.map((tool: { name: string }) => tool.name),
          ).toEqual(["search", "read", "run"]);
          speechCalls.length = 0;
          await callDot();
          const linked = launcher.getByText(/ · MCP$/);
          await linked.waitFor({ timeout: 12000 });
          const transcript =
            "Создай чат в personal и напиши в нём привет и пока";
          const repeatCaption = () =>
            page.evaluate((transcript) => {
              window.testDotChannel?.send(
                JSON.stringify({
                  type: "conversation.item.input_audio_transcription.completed",
                  item_id: "utterance_1",
                  content_index: 0,
                  transcript,
                }),
              );
            }, transcript);
          await repeatCaption();
          await repeatCaption();
          expect((await snapshot()).chats).toHaveLength(0);
          const operationId = crypto.randomUUID();
          const title = "Приветствие";
          const text = "привет и пока";
          const run = () =>
            mcp.rpc("tools/call", {
              name: "run",
              arguments: {
                action: "start",
                operationId,
                workspace: "personal",
                title,
                text,
              },
            });
          const reply = await run();
          expect(reply.isError).toBeUndefined();
          const result = reply.structuredContent.items[0];
          const state = await snapshot();
          expect(state.projects).toMatchObject([{ name: "Personal" }]);
          expect(state.chats).toHaveLength(1);
          expect(state.turns).toHaveLength(1);
          const chatId = state.chats[0].id;
          expect(state.chats[0].title).toBe(title);
          const turn = await core.waitFor(state.turns[0].id, "completed");
          expect(result).toMatchObject({ chatId, turnId: turn.id });
          const history = await core.conversation("page", { chatId, limit: 4 });
          expect(history.messages).toMatchObject([
            { role: "user", text },
            { role: "assistant", text: `Echo: ${text}` },
          ]);
          await page
            .getByText(`Message sent · ${title}`, { exact: true })
            .waitFor();
          expect(await page.getByText("Text result only").count()).toBe(0);
          await capture("native-live");
          if (Bun.env.INF_DOTS_CAPTURE)
            await page.locator(".dots-dock").screenshot({
              path: join(Bun.env.INF_DOTS_CAPTURE, "native-call.png"),
            });
          expect((await run()).isError).toBe(true);
          mcp.offline();
          await launcher.getByText(/MCP offline/).waitFor();
          await repeatCaption();
          await linked.waitFor();
          await online.waitFor();
          await repeatCaption();
          const duplicate = await run();
          expect(duplicate.isError).toBe(true);
          expect(duplicate.content[0].text).toContain("already received");
          const verification = await mcp.rpc("tools/call", {
            name: "read",
            arguments: { action: "info", chat: chatId },
          });
          expect(verification.structuredContent.items[0].chatId).toBe(chatId);
          const live = await page.evaluate(() => ({
            webRTC: window.testDotPeer?.connectionState,
            channel: window.testDotChannel?.readyState,
            syntheticTrack: window.testDotMic?.readyState,
            injectedEvents: window.testDotEvents,
          }));
          expect(live).toEqual({
            webRTC: "connected",
            channel: "open",
            syntheticTrack: "live",
            injectedEvents: [],
          });
          expect(
            (await requests()).filter((x) => x.endsWith("/stop")),
          ).toHaveLength(1);
          expect(speechCalls).toEqual([]);
          expect(await posts()).toBe(beforePosts);
          await button("End call").click();
          await expect
            .poll(
              async () =>
                (await requests()).filter((x) => x.endsWith("/stop")).length,
            )
            .toBe(2);
          await page.reload();
          await button("Settings").click();
          await button("Dots").click();
          await online.waitFor();
          await capture("native-restored");
          expect(
            (await requests()).filter((x) => x.endsWith("/links/oauth")),
          ).toHaveLength(0);
          expect(
            (await requests()).filter((x) => x.includes("ps/plugins/list")),
          ).toHaveLength(1);
          expect((await run()).isError).toBe(true);
          const final = await snapshot();
          expect(final.chats).toHaveLength(1);
          expect(final.turns).toHaveLength(1);
          const revoke = webkit ? "Revoke access" : "Disconnect ChatGPT";
          await button(revoke).click();
          await expect.poll(() => mcp.status()).toBe(401);
          await expect
            .poll(async () => (await core.plugin("inf.dots", "status")).mcp)
            .toBeUndefined();
          expect(!!(await core.plugin("inf.dots", "status")).control).toBe(
            !webkit,
          );
          expect(await posts()).toBe(beforePosts);
          expect(errors).toEqual([]);
          if (Bun.env.INF_DOTS_CAPTURE)
            await Bun.write(
              join(Bun.env.INF_DOTS_CAPTURE, "native-receipt.json"),
              `${JSON.stringify(
                {
                  broker: mcp.endpoint,
                  revoke,
                  simulatedChatGPT: true,
                  syntheticAudio: true,
                  voiceOutputTested: false,
                  transcript,
                  method: "tools/call",
                  action: "start",
                  project: state.projects[0].name,
                  chatId,
                  turnId: turn.id,
                  status: turn.status,
                  messages: history.messages.map(
                    ({ role, text }: { role: string; text: string }) => ({
                      role,
                      text,
                    }),
                  ),
                  beforeHangup: live,
                  extraRoomPosts: (await posts()) - beforePosts,
                  localTranscriptions: speechCalls.length,
                  duplicateRejected: true,
                  reconnected: true,
                  restoredAfterReload: true,
                  finalChats: final.chats.length,
                  finalTurns: final.turns.length,
                  afterDisconnect: await mcp.status(),
                },
                null,
                2,
              )}\n`,
            );
          return;
        }
        const speech = Bun.env.INF_DOTS_SPEECH;
        if (speech) {
          const name = "parakeet-tdt-0.6b-v3-int8.gguf";
          await mkdir(join(core.profile, "speech-models"), { recursive: true });
          await copyFile(
            join(speech, "speech-models", name),
            join(core.profile, "speech-models", name),
            constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
          );
        }
        const transcript = "Создай чат в personal и напиши в нём привет и пока";
        const title = "Приветствие";
        const text = "привет и пока";
        await Bun.write(
          join(home, "proposal.json"),
          JSON.stringify([
            null, // the ordinary text message above
            { actions: [{ action: "create", title, workspace: "personal" }] },
            {
              actions: [
                { action: "send", text, chat: speech ? "$created" : "current" },
              ],
            },
            null,
            { actions: [{ action: "create", title: "Unexpected duplicate" }] },
          ]),
        );
        const startVoice = async () => {
          await page.evaluate(() => {
            window.testDotChannel = undefined;
          });
          await callDot();
          await expect
            .poll(
              () => page.evaluate(() => window.testDotChannel?.readyState),
              {
                timeout: 12000,
              },
            )
            .toBe("open");
          await launcher.waitFor();
          await launcher
            .getByText(speech ? /Inf via chat/ : /Voice only/)
            .waitFor();
        };
        await startVoice();
        const event = (type: string, item_id = "utterance_1") =>
          page.evaluate(
            (data) => window.testDotChannel?.send(JSON.stringify(data)),
            { type, item_id, content_index: 0, transcript },
          );
        const completed =
          "conversation.item.input_audio_transcription.completed";
        const posts = async () =>
          (await requests()).filter(
            (x) => x.startsWith("POST ") && x.endsWith("/messages"),
          ).length;
        await event("response.output_audio_transcript.done");
        await event("conversation.item.input_audio_transcription.delta");
        await event("input_audio_buffer.committed");
        if (speech) {
          const bytes = await Bun.file(join(speech, "speech.m4a")).bytes();
          await page.evaluate(
            async (data) => window.playTestSpeech?.(data),
            Buffer.from(bytes).toString("base64"),
          );
        } else {
          await event(completed);
          await event(completed);
        }
        await launcher.getByText(/Inf via chat/).waitFor();
        await expect.poll(posts, { timeout: 26000 }).toBe(4);
        const snapshot = await core.call("state.snapshot");
        expect(snapshot.chats).toHaveLength(1);
        expect(snapshot.turns).toHaveLength(1);
        const chatId = snapshot.chats[0].id;
        expect(snapshot.projects).toMatchObject([{ name: "Personal" }]);
        expect(snapshot.chats[0].title).toBe(title);
        const turn = await core.waitFor(snapshot.turns[0].id, "completed");
        const history = await core.conversation("page", { chatId, limit: 4 });
        expect(history.messages).toMatchObject([
          { role: "user", text },
          { role: "assistant", text: `Echo: ${text}` },
        ]);
        const receipts = await Bun.file(join(home, "receipt.json")).json();
        const outgoing = receipts
          .filter((entry: { request_id?: string }) => entry.request_id)
          .slice(1);
        expect(outgoing).toHaveLength(3);
        expect(
          new Set(outgoing.map((x: { request_id: string }) => x.request_id))
            .size,
        ).toBe(3);
        for (const row of outgoing) {
          expect(row.request_id).toMatch(/^[a-f0-9-]{36}$/);
          expect(row.content.text).toStartWith(
            `Inf Control · ${row.request_id}`,
          );
          expect(row.content.text).toContain("create(title workspace?)");
          expect(row.content.text).toContain(
            "send(text chat? provider? model?)",
          );
          expect(row.content.text).not.toContain("rtc_fixture");
        }
        if (speech)
          expect(outgoing[0].content.text).toMatch(/создай чат.+привет.+пока/i);
        else expect(outgoing[0].content.text).toEndWith(transcript);
        for (const [index, name] of [
          [1, "create"],
          [2, "send"],
        ] as const) {
          const result = JSON.parse(
            outgoing[index].content.text.split("\n\nInf · ")[1].split("\n")[0],
          );
          expect(result).toMatchObject([{ action: name, items: [{ chatId }] }]);
          if (name === "send") expect(result[0].items[0].turnId).toBe(turn.id);
        }
        await page
          .getByText(`Message sent · ${title}`, { exact: true })
          .waitFor();
        await page.getByText("Text result only", { exact: true }).waitFor();
        expect(
          await page.evaluate(() => window.testDotPeer?.connectionState),
        ).toBe("connected");
        expect(
          await page.evaluate(() => window.testDotChannel?.readyState),
        ).toBe("open");
        expect(await page.evaluate(() => window.testDotEvents)).toEqual([]);
        expect(await page.evaluate(() => window.testDotMic?.readyState)).toBe(
          "live",
        );
        expect(
          (await requests()).filter((x) => x.endsWith("/stop")),
        ).toHaveLength(1);
        await capture(speech ? "voice-local" : "voice-bridge");
        const callState = await page.evaluate(() => ({
          webRTC: window.testDotPeer?.connectionState,
          channel: window.testDotChannel?.readyState,
          microphone: window.testDotMic?.readyState,
        }));
        if (Bun.env.INF_DOTS_CAPTURE)
          await page.locator(".dots-dock").screenshot({
            path: join(
              Bun.env.INF_DOTS_CAPTURE,
              speech ? "local-result.png" : "caption-result.png",
            ),
            animations: "disabled",
          });
        await event(completed);
        await launcher.click();
        await panel.getByText("Ready.", { exact: true }).last().waitFor();
        expect(await prompt.inputValue()).toBe("Not sent");
        expect(await panel.textContent()).not.toMatch(
          /"request"|Inf Control · |Inf · \[/,
        );
        await capture("voice-receipt");
        await button("Minimize chat").click();
        expect(await posts()).toBe(4);
        await button("End call").click();
        await expect
          .poll(
            async () =>
              (await requests()).filter((x) => x.endsWith("/stop")).length,
          )
          .toBe(2);
        // The fixture returns the same call ID on reconnect. A fresh WebRTC
        // channel replays the final event, exercising the persisted claim.
        await launcher.click();
        await startVoice();
        await event(completed);
        await page.getByText("Already received", { exact: true }).waitFor();
        await button("Revoke access").click();
        await launcher.getByText(/^00:\d\d$/).waitFor();
        await event(completed, "utterance_after_revocation");
        await button("End call").click();
        expect((await core.call("state.snapshot")).chats).toHaveLength(1);
        expect((await core.call("state.snapshot")).turns).toHaveLength(1);
        expect(await posts()).toBe(4);
        if (Bun.env.INF_DOTS_CAPTURE) {
          const final = await core.call("state.snapshot");
          const source = speech ? "parakeet" : "captions";
          const proof = {
            source,
            simulatedDot: true,
            provider: turn.providerId,
            transcript: outgoing[0].content.text.split("\n\n").at(-1),
            requests: outgoing.map((x: { request_id: string }) => x.request_id),
            results: outgoing
              .slice(1)
              .map((x: { content: { text: string } }) =>
                JSON.parse(
                  x.content.text.split("\n\nInf · ")[1].split("\n")[0],
                ),
              ),
            project: snapshot.projects[0].name,
            chatId,
            turnId: turn.id,
            status: turn.status,
            messages: history.messages.map(
              ({ role, text }: { role: string; text: string }) => ({
                role,
                text,
              }),
            ),
            beforeHangup: callState,
            afterReplay: {
              chats: final.chats.length,
              turns: final.turns.length,
              controlPosts: (await posts()) - 1,
            },
          };
          await Bun.write(
            join(Bun.env.INF_DOTS_CAPTURE, `acceptance-${source}.json`),
            JSON.stringify(proof, null, 2),
          );
        }
        const status = await core.plugin("inf.dots", "status");
        await core.plugin("inf.dots", "configure", {
          dot: "",
          expectedRevision: status.revision,
        });
        await launcher.waitFor({ state: "detached" });
        expect(
          (await requests()).filter(
            (x) => x.startsWith("POST ") && x.endsWith("/messages"),
          ),
        ).toHaveLength(4);
        expect(errors).toEqual([]);
      } catch (error) {
        await capture("room-error");
        throw error;
      } finally {
        attachment.resolve();
        await browser.close();
        await core.stop();
        await mcp?.stop();
      }
    },
    75000,
  );

test.skipIf(process.platform === "win32")(
  "Settings persists orchestration across reload for two independent chats, a follow-up action and revocation",
  async () => {
    const { browser, connect, errors } = await desktopHarness();
    const page = browser.pages()[0];
    await unavailableMCP(page);
    const { core, home, requests } = await dotsHost();
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const capture = async (label: string) => {
      if (Bun.env.INF_DOTS_CAPTURE)
        await page.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, `${label}.png`),
          animations: "disabled",
        });
    };
    const chats = async () => (await core.call("state.snapshot")).chats;
    try {
      await core.call("secrets.set", {
        set: "dots",
        key: "account",
        expectedRevision: 0,
        value: JSON.stringify(oauth),
      });
      await core.plugin("inf.dots", "refresh", {
        expectedRevision: 0,
        secretRevision: 1,
        connect: true,
      });
      await Bun.write(
        join(home, "proposal.json"),
        JSON.stringify([
          {
            actions: [
              { action: "create", title: "Design sketches" },
              { action: "create", title: "Release notes" },
            ],
          },
          { action: "pin", chat: "Design sketches" },
        ]),
      );
      await connect(page, (method, params) => core.call(method, params));
      await btn("Settings").click();
      await btn("Dots").click();
      await page
        .getByRole("heading", { name: "Manage Inf", exact: true })
        .waitFor();
      expect(await btn("Manage Inf").count()).toBe(0);
      await btn("Allow full access").waitFor();
      expect(await chats()).toEqual([]);
      expect(await requests()).toHaveLength(2);
      await capture("control-settings");
      await btn("Allow full access").click();
      await btn("Revoke access").waitFor();
      expect(await btn("Connect ChatGPT").count()).toBe(0);
      expect(
        await page.getByText("ChatGPT via MCP", { exact: true }).count(),
      ).toBe(0);
      expect((await core.plugin("inf.dots", "status")).control).toBeGreaterThan(
        0,
      );
      await page.reload();
      await btn("Settings").click();
      await btn("Dots").click();
      await btn("Revoke access").waitFor();
      await btn("Chat with Robin").click();
      const panel = page.getByRole("dialog", { name: "Robin" });
      await panel.getByText("Orchestrator", { exact: true }).waitFor();
      expect(
        await panel.getByRole("button", { name: "Manage Inf" }).count(),
      ).toBe(0);
      await panel
        .getByRole("textbox")
        .fill("Create two chats and pin Design sketches");
      await btn("Send to Dot").click();
      await expect.poll(chats, { timeout: 10000 }).toHaveLength(2);
      await expect
        .poll(
          async () =>
            (await chats()).find(
              (chat: { title: string }) => chat.title === "Design sketches",
            )?.pinned,
          { timeout: 10000 },
        )
        .toBe(true);
      await panel.getByText("Ready.", { exact: true }).waitFor();
      expect((await core.call("state.snapshot")).turns).toEqual([]);
      await expect
        .poll(
          async () =>
            (await requests()).filter((x) => x.startsWith("POST ")).length,
        )
        .toBe(3);
      await capture("control-done");
      const cleanHistory = async () => {
        const text = await panel.textContent();
        expect(text).toContain("Create two chats and pin Design sketches");
        expect(text).toContain("Create chat · Design sketches");
        expect(text).toContain("Create chat · Release notes");
        expect(text).not.toMatch(
          /"(request|action|actions)"|Inf Control · |Inf · \[|Orchestrate the user's/,
        );
        expect(
          await panel.locator('.dots-line[data-mine="true"]').count(),
        ).toBe(1);
      };
      await cleanHistory();
      expect(
        await panel.getByRole("button", { name: "Release notes" }).count(),
      ).toBe(1);
      await page.reload();
      await btn("Chat with Robin").click();
      await panel.getByText("Ready.", { exact: true }).waitFor();
      await cleanHistory();
      expect(
        await panel.getByRole("button", { name: "Release notes" }).count(),
      ).toBe(0);
      expect(await chats()).toHaveLength(2);
      await btn("Minimize chat").click();
      await btn("Settings").click();
      await btn("Dots").click();
      await btn("Revoke access").click();
      await btn("Chat with Robin").click();
      await panel.getByText("Personal Dot", { exact: true }).waitFor();
      await panel.getByRole("textbox").fill("Normal chat");
      await btn("Send to Dot").click();
      await expect
        .poll(
          async () =>
            (await requests()).filter((x) => x.startsWith("POST ")).length,
        )
        .toBe(4);
      await page.reload();
      await btn("Chat with Robin").click();
      await panel.getByText("Normal chat", { exact: true }).waitFor();
      expect(await panel.textContent()).not.toMatch(
        /"request"|Inf Control · |Inf · \[/,
      );
      expect(
        (await requests()).filter((x) => x.startsWith("POST ")),
      ).toHaveLength(4);
      expect(await chats()).toHaveLength(2);
      expect(errors).toEqual([]);
    } catch (error) {
      await capture("control-error");
      throw error;
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  40000,
);

test.skipIf(process.platform === "win32")(
  "a Dot can start two local agents and collect both results, without replay on reload",
  async () => {
    const { browser, connect, errors } = await desktopHarness();
    const page = browser.pages()[0];
    await unavailableMCP(page);
    const { core, home, requests } = await dotsHost();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const panel = page.getByRole("dialog", { name: "Robin" });
    try {
      await core.useEchoFixture();
      await core.call("secrets.set", {
        set: "dots",
        key: "account",
        expectedRevision: 0,
        value: JSON.stringify(oauth),
      });
      await core.plugin("inf.dots", "refresh", {
        expectedRevision: 0,
        secretRevision: 1,
        connect: true,
      });
      await core.plugin("inf.dots", "configure", {
        expectedRevision: 1,
        dot: "one",
        control: true,
      });
      const tasks = [
        { title: "Макет", text: "Сделай макет" },
        { title: "Тесты", text: "Проверь сборку" },
      ];
      await Bun.write(
        join(home, "proposal.json"),
        JSON.stringify([
          { actions: tasks.map((task) => ({ action: "start", ...task })) },
          {
            actions: tasks.map((task) => ({
              action: "wait",
              chat: task.title,
            })),
          },
        ]),
      );
      await connect(page, (method, params) => core.call(method, params));
      await button("Settings").click();
      await button("Appearance").click();
      await button("Dark").click();
      await button("General").click();
      await page.locator("#interface-language").click();
      await page.getByRole("option", { name: "Русский", exact: true }).click();
      await page.locator('html[lang="ru"]').waitFor();
      await button("Dots").click();
      await button("Отозвать доступ").waitFor();
      await button("Чат с Robin").click();
      await panel.getByText("Оркестратор", { exact: true }).waitFor();
      await panel
        .getByRole("textbox")
        .fill("Запусти двух агентов и собери результаты");
      await button("Отправить Dot").click();
      await panel
        .getByText("Ready.", { exact: true })
        .waitFor({ timeout: 15000 });
      const snapshot = await core.call("state.snapshot");
      expect(snapshot.chats).toHaveLength(2);
      expect(snapshot.turns).toHaveLength(2);
      for (const turn of snapshot.turns)
        expect(turn).toMatchObject({
          status: "completed",
          providerId: "inf.provider-test",
        });
      const history = await Bun.file(join(home, "receipt.json")).json();
      const summary = history.at(-2).content.text;
      for (const { text } of tasks) expect(summary).toContain(`Echo: ${text}`);
      expect(await panel.textContent()).not.toMatch(
        /"(request|action|actions)"|Inf Control · |Inf · \[|Echo:|Проверьте результат/,
      );
      if (Bun.env.INF_DOTS_CAPTURE)
        await panel.screenshot({
          path: join(Bun.env.INF_DOTS_CAPTURE, "ru-agents.png"),
          animations: "disabled",
        });
      await page.reload();
      await button("Чат с Robin").click();
      await panel.getByText("Ready.", { exact: true }).waitFor();
      expect((await core.call("state.snapshot")).turns).toHaveLength(2);
      expect(
        (await requests()).filter((x) => x.startsWith("POST ")),
      ).toHaveLength(3);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  45000,
);
