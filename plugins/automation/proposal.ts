import {
  type Input,
  type PluginContext,
  PluginError,
  type ToolRequest,
  text,
} from "@inf.codes/plugin-sdk/server";
import { nextAt, type Plan } from "./scheduler.ts";
import { create, parsePlan } from "./tasks.ts";

type DraftRow = {
  cursor: number;
  turnId: string;
  draft: string;
  proof: string;
};

function stale(): never {
  throw new PluginError(
    "stale_review",
    "This automation draft is no longer available.",
  );
}

// A live tool invocation supplies the source chat and turn. The model never
// receives a review proof, a task ID or a way to invoke the scheduler.
async function propose(ctx: PluginContext, tool: ToolRequest) {
  const turn = await ctx.turns.get({ turnId: tool.turnId });
  if (turn.initiator?.split("/").includes("inf.automation"))
    throw new PluginError(
      "permission_denied",
      "Scheduled runs cannot propose automations.",
    );
  const draft = parsePlan(tool.arguments);
  if (Object.keys(tool.arguments.schedule as Input).length !== 2)
    throw new PluginError("invalid_params", "Choose a single schedule.");
  if (draft.timezone !== "local") await nextAt(ctx, draft);
  else if (draft.schedule.kind !== "delay") {
    // The reviewing device resolves local wall time before confirmation.
    // Validate syntax now without guessing which time zone the user will use.
    await ctx.jobs.next({
      timezone: "UTC",
      after: 0,
      ...(draft.schedule.kind === "once"
        ? { once: draft.schedule.at }
        : { cron: draft.schedule.expression }),
    });
  }
  const { changes } = await ctx.db.run({
    sql: `INSERT INTO proposals(turnId, source, proof, draft)
      VALUES (?, ?, lower(hex(randomblob(24))), ?) ON CONFLICT(turnId) DO NOTHING`,
    params: [tool.turnId, tool.chatId, JSON.stringify(draft)],
  });
  if (!changes)
    throw new PluginError(
      "duplicate_proposal",
      "This turn already has a draft.",
    );
  return {
    scheduled: false,
    status: "awaiting_user_confirmation",
    message: "Ask the user to review and confirm the draft in Inf.",
  };
}

async function pending(ctx: PluginContext, source: string) {
  // A proposal can be written before its turn fails. Limit the response to
  // completed turns without letting failed retries bury an older valid draft.
  const result = [];
  let before = Number.MAX_SAFE_INTEGER;
  const limit = 6;
  while (result.length < limit) {
    const rows = await ctx.db.all<DraftRow>({
      sql: `SELECT rowid AS cursor, turnId, draft, proof FROM proposals
        WHERE source=? AND rowid<? AND dismissed=0 AND NOT EXISTS (
          SELECT 1 FROM automations WHERE requestId='proposal:' || proposals.turnId
        ) ORDER BY rowid DESC LIMIT ?`,
      params: [source, before, limit],
    });
    for (const { cursor, turnId, draft, proof } of rows) {
      before = cursor;
      const turn = await ctx.turns.get({ turnId });
      if (turn.chatId !== source || turn.status !== "completed") continue;
      result.push({
        source,
        turnId,
        proof,
        plan: JSON.parse(draft) as Plan,
        agent: { provider: turn.providerId, model: turn.model },
        confirmed: false,
      });
      if (result.length === limit) break;
    }
    if (rows.length < limit) break;
  }
  return result;
}

export function registerProposals(ctx: PluginContext) {
  ctx.tools.register(async (tool) => {
    try {
      return await propose(ctx, tool);
    } catch (error) {
      if (
        error instanceof PluginError &&
        ["invalid_params", "duplicate_proposal", "permission_denied"].includes(
          error.code,
        )
      )
        throw error;
      throw new PluginError(
        "proposal_failed",
        "Could not prepare an automation draft.",
      );
    }
  });
  ctx.rpc.handle("proposals", (input) => pending(ctx, text(input, "source")));
  ctx.rpc.handle("dismissProposal", async (input) => {
    const { changes } = await ctx.db.run({
      sql: `UPDATE proposals SET dismissed=1
        WHERE source=? AND turnId=? AND proof=? AND dismissed=0
        AND NOT EXISTS (SELECT 1 FROM automations WHERE requestId='proposal:' || proposals.turnId)`,
      params: [
        text(input, "source"),
        text(input, "turnId"),
        text(input, "proof"),
      ],
    });
    if (!changes) stale();
    return { dismissed: true };
  });
  ctx.rpc.handle("confirmProposal", async (input) => {
    const source = text(input, "source");
    const turnId = text(input, "turnId");
    const proof = text(input, "proof");
    if (
      !(await ctx.db.get({
        sql: "SELECT 1 FROM proposals WHERE source=? AND turnId=? AND proof=? AND dismissed=0",
        params: [source, turnId, proof],
      }))
    )
      stale();
    // create checks the completed source turn, revalidates the edited plan
    // and checks this proof again in the INSERT that consumes the request ID.
    return create(ctx, {
      source,
      turnId,
      proof,
      requestId: `proposal:${turnId}`,
      plan: input.plan,
    });
  });
}
