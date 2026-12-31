import { expect, test } from "bun:test";
import { join } from "node:path";
import { pairingEmoji } from "../../../packages/transport/pairing";
import { root, start, target } from "./harness";

const cli = join(root, "apps/cli/index.ts");

test.skipIf(process.platform === "win32")(
  "devices join reads a hidden invitation, waits for the owner and joins the server profile",
  async () => {
    const relay = Bun.spawn(
      [join(target, "debug", "inf-relay"), "serve", "127.0.0.1:0"],
      {
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    const owner = start();
    const server = start();
    try {
      const relayUrl = new TextDecoder()
        .decode((await relay.stdout.getReader().read()).value)
        .trim();
      const { networkId } = await owner.call("network.create", {
        deviceId: "owner",
        relayUrl,
      });
      expect((await server.call("network.list")).configured).toBe(false);
      const { token, id } = await owner.call("network.invite", {
        deviceId: "build-server",
        role: "node",
      });
      const flags = ["--profile", server.profile, "devices", "join"];
      const invoke = (input: string, ...args: string[]) =>
        Bun.spawnSync(["bun", cli, ...flags, ...args], {
          stdin: Buffer.from(input),
          timeout: 5000,
        });
      for (const [input, args] of [
        ["", ["--token", "do-not-print-this"]],
        ["not-an-invitation\n", []],
        ["", []],
      ] as const) {
        const rejected = invoke(input, ...args);
        expect(rejected.exitCode).toBe(args.length ? 2 : 1);
        expect(rejected.stderr.toString()).not.toContain("do-not-print-this");
        expect(rejected.stderr.toString()).not.toContain("not-an-invitation");
      }
      const phone = await owner.call("network.invite", {
        deviceId: "phone",
        role: "client",
      });
      const wrongRole = invoke(`${phone.token}\n`);
      expect(wrongRole.exitCode).toBe(1);
      expect(wrongRole.stderr.toString().includes(phone.token)).toBe(false);
      const denied = await owner.call("network.invite", {
        deviceId: "declined",
        role: "node",
      });
      const attempt = Bun.spawn(["bun", cli, ...flags], {
        stdin: Buffer.from(`${denied.token}\n`),
        stderr: "pipe",
        timeout: 10_000,
      });
      try {
        const stderr = attempt.stderr
          .pipeThrough(new TextDecoderStream())
          .getReader();
        let message = "";
        let declined = false;
        while (true) {
          const part = await stderr.read();
          if (part.done) break;
          message += part.value;
          if (!declined && message.includes("Waiting for approval")) {
            declined = true;
            await owner.call("network.cancel", { id: denied.id });
          }
        }
        expect(await attempt.exited).toBe(1);
        expect(declined).toBe(true);
        expect(message.includes(denied.token)).toBe(false);
        expect(message).toContain("pairing_failed");
        expect((await server.call("network.list")).configured).toBe(false);
      } finally {
        if (attempt.exitCode === null) attempt.kill();
      }
      const decoder = new TextDecoder();
      let output = "";
      let pasted = false;
      const child = Bun.spawn(["bun", cli, "devices", "join"], {
        env: { ...process.env, INF_PROFILE: server.profile },
        terminal: {
          data(tty, bytes) {
            output += decoder.decode(bytes, { stream: true });
            if (!pasted && output.includes("(hidden)")) {
              pasted = true;
              tty.write(`${token}\r`);
            }
          },
        },
      });
      try {
        for (
          let i = 0;
          i < 200 &&
          child.exitCode === null &&
          !output.includes("Waiting for approval");
          i++
        )
          await Bun.sleep(50);
        expect(output.includes(token.slice(0, 24))).toBe(false);
        expect(output).toContain("Waiting for approval");
        expect(child.exitCode).toBeNull();
        const [request] = await owner.call("network.pending");
        expect(request.id).toBe(id);
        expect(output).toContain(
          pairingEmoji(request.fingerprint) ?? "invalid",
        );
        expect(output).toContain(request.fingerprint);
        await owner.call("network.approve", {
          id,
          fingerprint: request.fingerprint,
        });
        expect(await child.exited).toBe(0);
        expect(output).toContain('"joined": true');
        expect(await server.call("network.list")).toMatchObject({
          configured: true,
          networkId,
          deviceId: "build-server",
        });
        const again = invoke("unused\n");
        expect(again.exitCode).toBe(1);
        expect(again.stderr.toString()).toContain("already_connected");
      } finally {
        if (child.exitCode === null) child.kill();
        child.terminal?.close();
      }
    } finally {
      await owner.stop();
      await server.stop();
      relay.kill();
      await relay.exited;
    }
  },
  25_000,
);
