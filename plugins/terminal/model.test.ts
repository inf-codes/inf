import { expect, test } from "bun:test";
import type { Action, Dispatch, Json } from "@inf.codes/plugin-sdk";
import { decode, list, metadata, session, writer } from "./model";

function row(i: number) {
  return {
    id: String(i).padStart(6, "0"),
    title: `sh #${i}`,
    projectId: null,
    exitCode: null,
  };
}

test("terminal pages keep the node and use the last ID, past 500 sessions", async () => {
  const catalog = Array.from({ length: 521 }, (_, i) => row(i + 1));
  const calls: Action[] = [];
  const dispatch: Dispatch = async (target, action) => {
    expect(target).toBe("laptop");
    calls.push(action);
    return calls.length === 1
      ? { items: catalog.slice(0, 512), more: true }
      : { items: catalog.slice(512), more: false };
  };
  expect(await list(dispatch, "laptop", new AbortController().signal)).toEqual(
    catalog,
  );
  expect(calls).toEqual([
    { plugin: "terminal", action: "list", payload: null },
    { plugin: "terminal", action: "list", payload: { after: row(512).id } },
  ]);
  expect(metadata({ revision: 2, count: 521 })).toEqual({
    revision: 2,
    count: 521,
  });
  expect(metadata({ revision: 1, count: -1 })).toBeUndefined();
  expect(() => session({ ...row(1), title: null })).toThrow();
});

test("cancelled or broken catalogs do not loop or silently duplicate sessions", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  await expect(
    list(async () => ({ items: [row(4)], more: true }), "mac", signal),
  ).rejects.toThrow("cursor");
  await expect(
    list(async () => ({ items: [], more: true }), "mac", signal),
  ).rejects.toThrow("page");
  let calls = 0;
  await list(
    async () => {
      calls++;
      controller.abort();
      return { items: [row(9)], more: true };
    },
    "mac",
    signal,
  );
  expect(calls).toBe(1);
});

test("stream frames validate cursor continuity, history bounds and shared geometry", () => {
  const frame = {
    data: btoa("\x1b\xff"),
    next: 7,
    end: 10,
    cols: 90,
    rows: 24,
    reset: false,
    more: true,
    exitCode: 0,
  };
  expect(decode(frame, 5)).toEqual({
    data: new Uint8Array([27, 255]),
    size: { cols: 90, rows: 24 },
    next: 7,
    end: 10,
    more: true,
    done: false,
    reset: false,
  });
  expect(decode({ ...frame, reset: true, end: 7, more: false }, 0).done).toBe(
    true,
  );
  for (const invalid of [
    { end: 6 },
    { end: 7 },
    { cols: 1001 },
    { rows: 0 },
    { data: "" },
    { next: 8 },
    { reset: true },
    { next: 3 },
    { data: "not@base64" },
  ])
    expect(() => decode({ ...frame, ...invalid }, 5)).toThrow();
  // Older hosts send the bytes without a size or replay watermark.
  const prior = {
    data: "",
    next: 2,
    reset: false,
    more: false,
    exitCode: null,
  };
  expect(decode(prior, 2).size).toBeUndefined();
});

test("large UTF-8 input is split into ordered bytes and pending keys survive folding", async () => {
  const gate = Promise.withResolvers<boolean>();
  const calls: Action[] = [];
  const out = writer(
    async (target, action) => {
      expect(target).toBe("work");
      calls.push(action);
      return gate.promise;
    },
    "work",
    "token",
    () => {
      throw Error("unexpected write failure");
    },
  );
  const pasted = `${"a".repeat(12 * 1024 - 1)}я👋`;
  out.resize(80, 24);
  out.resize(90, 30);
  out.resize(109, 28);
  out.send(pasted);
  out.send("\xff", true);
  out.send("\r");
  out.detach();
  out.send("ignored");
  expect(calls).toHaveLength(1);
  gate.resolve(true);
  await Bun.sleep(0);
  expect(calls.slice(0, 2).map((c) => c.payload)).toEqual([
    { id: "token", cols: 80, rows: 24 },
    { id: "token", cols: 109, rows: 28 },
  ]);
  const bytes = calls.slice(2).map((c) => {
    expect(c.action).toBe("write");
    const payload = c.payload as { id: string; data: string };
    expect(payload.id).toBe("token");
    const chunk = Buffer.from(payload.data, "base64");
    expect(chunk.byteLength).toBeLessThanOrEqual(12 * 1024);
    return chunk;
  });
  expect(bytes).toHaveLength(2);
  expect(Buffer.concat(bytes)).toEqual(
    Buffer.concat([Buffer.from(pasted), Buffer.from([255, 13])]),
  );
});

test("do not replay unacknowledged writes, oversized pastes or cancelled input", async () => {
  for (const mode of ["outcome_unknown", "too_large", "stopped"]) {
    const gate = Promise.withResolvers<Json>();
    const errors: unknown[] = [];
    let calls = 0;
    const out = writer(
      async () => {
        calls++;
        return gate.promise;
      },
      "work",
      "shell",
      (reason) => errors.push(reason),
    );
    if (mode === "too_large") out.send("я".repeat(131073));
    out.send("first");
    out.send("second");
    if (mode === "stopped") out.stop();
    if (mode === "outcome_unknown") gate.reject(mode);
    else gate.resolve(true);
    await Bun.sleep(0);
    out.send("\r");
    expect(calls).toBe(mode === "too_large" ? 0 : 1);
    expect(errors).toEqual(mode === "stopped" ? [] : [mode]);
  }
});
