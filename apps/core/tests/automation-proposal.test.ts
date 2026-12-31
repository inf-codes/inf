import { expect, test } from "bun:test";
import { draft, setupProposal } from "./automation-fixture";

test("a tool can only prepare its own draft and a completed reply can be confirmed once", async () => {
  const { core, chat, send, query } = await setupProposal();
  const source = chat.id;
  const pending = () => query("proposals", { source });
  try {
    await expect(query("tool.run", { arguments: draft })).rejects.toMatchObject(
      { code: "permission_denied" },
    );
    const turn = await send("inspect");
    const messages = await core.conversation("history", { chatId: source });
    const report = JSON.parse(messages.at(-1).text);
    expect(report.names).toContain("propose_automation");
    expect(report.names).toContain("inf_control");
    expect(report).toMatchObject({
      result: { scheduled: false, status: "awaiting_user_confirmation" },
      duplicate: "duplicate_proposal",
      malformed: "invalid_params",
      forged: "invalid_params",
      injected: "invalid_params",
    });
    const [proposal] = await pending();
    expect(proposal).toMatchObject({
      source,
      turnId: turn.id,
      plan: draft,
      confirmed: false,
    });
    expect(JSON.stringify(report)).not.toContain(proposal.proof);
    expect(await query("proposals", { source: "another" })).toEqual([]);
    const plan = {
      ...draft,
      timezone: "UTC",
      title: "User edit",
      steps: ["Summarize failures."],
    };
    const input = { source, turnId: turn.id, proof: proposal.proof, plan };
    for (const bad of [
      { source: "other" },
      { turnId: "other" },
      { proof: "fake" },
    ]) {
      await expect(
        query("confirmProposal", { ...input, ...bad }),
      ).rejects.toMatchObject({ code: "stale_review" });
    }
    await expect(
      query("create", { ...input, requestId: `proposal:${turn.id}` }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect(await query("tasks")).toEqual([]);
    const saved = await query("confirmProposal", input);
    expect(saved).toMatchObject({ source, plan });
    expect(await query("confirmProposal", input)).toMatchObject({
      id: saved.id,
    });
    await expect(
      query("confirmProposal", {
        ...input,
        plan: { ...plan, title: "another" },
      }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    expect(await pending()).toEqual([]);
    expect(await query("tasks")).toHaveLength(1);
    await expect(query("dismissProposal", input)).rejects.toMatchObject({
      code: "stale_review",
    });
  } finally {
    await core.stop();
  }
});

test("incomplete turns cannot be approved and dismissed fallback drafts stay closed", async () => {
  const { core, chat, send, query } = await setupProposal();
  const source = chat.id;
  const pending = () => query("proposals", { source });
  try {
    await send("failed");
    expect(await pending()).toEqual([]);
    const valid = await send("fallback");
    for (let i = 0; i < 6; i++) await send("failed");
    const drafts = await pending();
    expect(drafts).toHaveLength(1);
    const [proposal] = drafts;
    expect(proposal.turnId).toBe(valid.id);
    expect(await query("dismissProposal", proposal)).toEqual({
      dismissed: true,
    });
    await expect(query("confirmProposal", proposal)).rejects.toMatchObject({
      code: "stale_review",
    });
    expect(await pending()).toEqual([]);
    expect(await query("tasks")).toEqual([]);
  } finally {
    await core.stop();
  }
});
