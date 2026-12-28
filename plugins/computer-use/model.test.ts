import { expect, test } from "bun:test";
import type { NetworkView } from "@inf.codes/plugin-sdk";
import {
  namedOptions,
  ownerKey,
  readReview,
  reviewKey,
  type Session,
} from "./model";

test("chat and provider labels are read once and only duplicates need IDs", () => {
  const rows = Array.from({ length: 2000 }, (_, index) => ({
    id: String(index),
    name: index % 2 ? `Unique ${index}` : "Shared",
  }));
  let reads = 0;
  const options = namedOptions(rows, (row) => {
    reads++;
    return row.name;
  });
  expect(reads).toBe(rows.length);
  expect(options).toHaveLength(rows.length);
  expect(options[0]).toEqual({ value: "0", label: "Shared · 0" });
  expect(options[1000]).toEqual({ value: "1000", label: "Shared · 1000" });
  expect(options[1999]).toEqual({ value: "1999", label: "Unique 1999" });
  expect(rows[1000].name).toBe("Shared");
  expect(namedOptions([rows[0]], (row) => row.name)[0].label).toBe("Shared");
});

const groupA = "a".repeat(64);
const groupB = "b".repeat(64);
const groupC = "c".repeat(64);

function view(owner?: string, first?: string, second?: string): NetworkView {
  const node = (scope?: string) => ({
    online: true,
    snapshot: { revision: 1, plugins: { settings: scope ? { scope } : null } },
  });
  return {
    local: null,
    phoneId: "phone",
    nodes: { mac: node(owner), first: node(first), second: node(second) },
  };
}

const access: Session = {
  id: "same-session",
  chatId: "same-chat",
  provider: "codex",
  mode: "window",
  route: "driver",
  status: "connected",
  ticket: "same-ticket",
  expiresAt: 1,
  tools: ["read", "type"],
};

test("a group change replaces setup and review even with reused runtime and ticket IDs", () => {
  const key = (state: NetworkView) => ownerKey(state, "mac", "same-runtime");
  const a = key(view(groupA));
  const b = key(view(groupB));
  expect(a).not.toBe(b);
  expect(reviewKey(a, access)).not.toBe(reviewKey(b, access));
  expect(key(view(undefined, groupA, groupA))).toBe(a);
  expect(key(view(undefined, groupB, groupB))).toBe(b);
  expect(key(view(groupA, groupB, groupB))).toBe(a);
  const conflict = key(view(undefined, groupA, groupB));
  const reordered = key(view(undefined, groupB, groupA));
  const changed = key(view(undefined, groupA, groupC));
  expect(conflict).toBe(reordered);
  expect(reviewKey(conflict, access)).toBe(reviewKey(reordered, access));
  const owners = [key(view()), a, b, conflict, changed];
  expect(new Set(owners).size).toBe(owners.length);
  expect(new Set(owners.map((owner) => reviewKey(owner, access))).size).toBe(
    owners.length,
  );
  expect(key(view())).not.toBe(a);
  expect(key({ ...view(groupA), phoneId: "other" })).not.toBe(a);
  expect(ownerKey(view(groupA), "mac", "restarted")).not.toBe(a);
  for (const change of [
    { chatId: "other" },
    { provider: "other" },
    { ticket: "next" },
  ]) {
    expect(reviewKey(a, { ...access, ...change })).not.toBe(
      reviewKey(a, access),
    );
  }
});

test("incomplete or stale input details cannot produce a one-time approval", () => {
  const review = {
    id: access.id,
    ticket: "same-ticket",
    target: "Fixture window",
    tool: "type",
    proof: "synthetic",
    label: "Note",
    parameter: "Text",
  };
  expect(readReview(review, access)?.parameter).toBe("Text");
  for (const change of [
    { id: "other" },
    { ticket: "old" },
    { target: "" },
    { proof: "" },
    { tool: "click" },
    { label: "" },
    { parameter: "" },
  ]) {
    expect(readReview({ ...review, ...change }, access)).toBeUndefined();
  }
});
