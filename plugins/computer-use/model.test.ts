import { expect, test } from "bun:test";
import type { NetworkView } from "@inf.codes/plugin-sdk";
import { ownerKey, readReview, reviewKey, type Session } from "./model";

const groupA = "a".repeat(64);
const groupB = "b".repeat(64);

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
  expect(key(view(undefined, groupA, groupB))).toBe(key(view()));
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
