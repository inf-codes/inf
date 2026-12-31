import { expect, test } from "bun:test";
import {
  draft,
  savedPlan,
  savedRequest,
  setupProposal,
} from "./automation-fixture";

test("saved message previews validate the draft without creating or authorizing anything", async () => {
  const { core, chat, send, query } = await setupProposal();
  try {
    const source = chat.id;
    const turn = await send(savedRequest);
    const params = {
      draft: savedPlan,
      source,
      turnId: turn.id,
      timezone: "UTC",
    };
    const plan = { ...savedPlan, timezone: "UTC" };
    const preview = await query("preview", params);
    expect(preview).toMatchObject({
      created: false,
      plan,
      agent: { provider: turn.providerId },
    });
    expect(preview.proof).toBeUndefined();
    for (const patch of [
      { source: "unrelated" },
      { draft: { ...savedPlan, proof: "fake" } },
      { draft: { ...savedPlan, steps: [42] } },
      {
        draft: {
          ...savedPlan,
          schedule: { ...savedPlan.schedule, taskId: "fake" },
        },
      },
      { draft: { ...savedPlan, schedule: { kind: "delay", minutes: 0 } } },
    ])
      await expect(
        query("preview", { ...params, ...patch }),
      ).rejects.toMatchObject({ code: "invalid_params" });
    expect(await query("proposals", { source })).toEqual([]);
    expect(await query("tasks")).toEqual([]);

    const edited = { ...plan, title: "Edited by user" };
    const input = {
      source,
      turnId: turn.id,
      plan: edited,
      requestId: `message:${turn.id}`,
    };
    const task = await query("create", input);
    expect(await query("create", input)).toMatchObject({ id: task.id });
    expect(await query("preview", params)).toMatchObject({
      created: true,
      plan: edited,
    });
    const native = await send("inspect");
    await expect(
      query("preview", { ...params, turnId: native.id }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect(await query("tasks")).toHaveLength(1);
  } finally {
    await core.stop();
  }
});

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
    const history = await core.conversation("history", { chatId: source });
    expect(history.at(-1).text).toBe(
      "Review and confirm the draft in Inf to schedule it.",
    );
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
