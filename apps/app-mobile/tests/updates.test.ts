import { expect, test } from "bun:test";
import {
  AndroidUpdater,
  type UpdateDriver,
  updateInterval,
} from "../src/updates";

const current = "0.1.0";
const version = "0.1.1";
const info = { current, ready: null, automatic: true };
const available = { status: "available", version, size: 64000000 } as const;

function fixture(options: Partial<UpdateDriver> = {}) {
  const calls: unknown[] = [];
  let now = 0;
  const driver: UpdateDriver = {
    info: async () => info,
    automatic: (enabled) => {
      calls.push(enabled);
    },
    check: async (automatic, requested) => {
      calls.push({ automatic, requested });
      return { status: "current" };
    },
    install: async (version, settings) => {
      calls.push({ version, settings });
      return "installer";
    },
    ...options,
  };
  const updater = new AndroidUpdater(driver, () => now);
  return {
    calls,
    driver,
    updater,
    advance: (elapsed: number) => {
      now += elapsed;
    },
  };
}

test("other platforms and unsigned builds do not poll or handle commands", async () => {
  const { calls, updater } = fixture({ info: async () => null });
  for (const client of [new AndroidUpdater(null), updater]) {
    expect(await client.initialize()).toBeFalse();
    await client.foreground(true);
    await client.command({ operation: "check" });
    await client.command({ operation: "install", version });
    expect(client.snapshot()).toBeNull();
  }
  expect(calls).toEqual([]);
});

test("polls on launch and every six foreground hours, honours the saved switch and allows a manual check", async () => {
  const { updater, calls, advance } = fixture();
  await updater.initialize();
  await updater.foreground(true);
  advance(updateInterval - 1);
  await updater.foreground(true);
  await updater.foreground(false);
  advance(1);
  await updater.foreground(false);
  expect(calls).toEqual([{ automatic: true, requested: "" }]);
  await updater.foreground(true);
  expect(calls).toHaveLength(2);
  await updater.command({ operation: "automatic", enabled: false });
  advance(updateInterval);
  await updater.foreground(true);
  await updater.command({ operation: "check" });
  expect(calls.slice(2)).toEqual([false, { automatic: false, requested: "" }]);
  await updater.command({ operation: "automatic", enabled: true });
  expect(calls.slice(4)).toEqual([true, { automatic: true, requested: "" }]);
  expect(updater.snapshot()?.status).toBe("current");
});

test("metered downloads require the exact advertised version, even with automatic checks off", async () => {
  const { driver, calls, updater } = fixture({
    info: async () => ({ ...info, automatic: false }),
    check: async () => available,
  });
  await updater.initialize();
  await updater.foreground(true);
  expect(updater.snapshot()?.status).toBe("idle");
  await updater.command({ operation: "check" });
  expect(updater.snapshot()).toMatchObject({
    status: "available",
    available: version,
    size: available.size,
  });
  driver.check = async (automatic, requested) => {
    calls.push({ automatic, requested });
    return { status: "ready", version };
  };
  await updater.unmetered();
  await updater.command({ operation: "install", version });
  await updater.command({ operation: "download", version: "2.0.0" });
  expect(calls).toBeEmpty();
  await updater.command({ operation: "download", version });
  expect(calls).toEqual([{ automatic: false, requested: version }]);
  expect(updater.snapshot()?.ready).toBe(version);
  expect(updater.snapshot()?.available).toBeUndefined();
});

test("an unmetered network recovers interrupted updates on resume and does not start the installer", async () => {
  const { driver, updater, calls } = fixture({ check: async () => available });
  await updater.initialize();
  await updater.foreground(true);
  await updater.foreground(false);
  driver.check = async () => ({ status: "downloadFailed" });
  await updater.unmetered();
  expect(updater.snapshot()?.status).toBe("available");
  await updater.foreground(true);
  expect(updater.snapshot()?.status).toBe("downloadFailed");
  driver.check = async () => ({ status: "ready", version });
  await updater.unmetered();
  expect(updater.snapshot()?.ready).toBe(version);
  await updater.command({ operation: "install", version: "0.1.2" });
  await updater.command({ operation: "settings", version });
  expect(calls).toBeEmpty();
});

test("one download at a time, progress stops after verification and a failed signature blocks installs", async () => {
  const pending = Promise.withResolvers<{ status: "signatureFailed" }>();
  const { updater, calls } = fixture({
    check: async () => {
      calls.push("check");
      return pending.promise;
    },
  });
  const statuses: unknown[] = [];
  const stop = updater.subscribe(() =>
    statuses.push(updater.snapshot()?.status),
  );
  await updater.initialize();
  const first = updater.foreground(true);
  updater.progress(-1);
  updater.progress(45);
  expect(updater.snapshot()?.percent).toBe(45);
  await updater.command({ operation: "check" });
  await updater.command({ operation: "automatic", enabled: false });
  updater.progress(100);
  pending.resolve({ status: "signatureFailed" });
  await first;
  updater.progress(16);
  await updater.command({ operation: "install", version });
  expect(updater.snapshot()).toMatchObject({
    ready: null,
    automatic: false,
    status: "signatureFailed",
  });
  expect(calls).toEqual(["check", false]);
  stop();
  expect(statuses).toEqual([
    "idle",
    "checking",
    "downloading",
    "progress",
    "progress",
    "verifying",
    "signatureFailed",
  ]);
});

test("a cached verified APK survives an outage, permission and install require separate foreground taps", async () => {
  const { driver, updater, calls, advance } = fixture({
    info: async () => ({ ...info, ready: version }),
    check: async () => ({ status: "checkFailed" }),
    install: async (_, settings) => {
      calls.push(settings);
      return settings ? "settings" : "permission";
    },
  });
  await updater.initialize();
  await updater.foreground(true);
  advance(updateInterval);
  await updater.foreground(true);
  expect(updater.snapshot()?.ready).toBe(version);
  await updater.command({ operation: "install", version });
  expect(updater.snapshot()?.status).toBe("permission");
  await updater.command({ operation: "install", version });
  await updater.command({ operation: "settings", version });
  await updater.foreground(false);
  await updater.command({ operation: "install", version });
  await updater.foreground(true);
  expect(calls).toEqual([false, true]);
  expect(updater.snapshot()?.status).toBe("ready");
  driver.install = async () => "installer";
  await updater.command({ operation: "install", version });
  expect(updater.snapshot()?.status).toBe("ready");
  driver.install = async () => "invalid";
  await updater.command({ operation: "install", version });
  expect(updater.snapshot()).toMatchObject({
    status: "signatureFailed",
    ready: null,
  });
  driver.check = async () => ({ status: "current" });
  await updater.command({ operation: "check" });
  expect(updater.snapshot()?.status).toBe("current");
});
