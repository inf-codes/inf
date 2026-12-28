// A local protocol peer. Only explicit test scenarios are handled. Never
// execute a prompt or use a credential, a network connection or an account.
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";
import copy from "./fixture.ru.json";
import graph from "./graph.fixture.ru.json";

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const protocol = process.argv[2];
const direct = protocol === "codex";
const claude = protocol === "claude";
const acp = protocol === "acp";
let session = "fixture";
const active = "active";

async function next() {
  const { value } = await lines.next();
  if (!value) throw new Error("Missing Inf request");
  return JSON.parse(value);
}

function write(value: unknown) {
  console.log(JSON.stringify(value));
}

function delta(...deltas: unknown[]) {
  write({ method: "thread/delta", params: { deltas } });
}

async function begin() {
  const init = await next();
  if (claude) {
    write({
      type: "control_response",
      response: { request_id: "1", subtype: "success", response: {} },
    });
    return { open: null, start: await next() };
  }
  write({
    id: init.id,
    result: direct
      ? {}
      : acp
        ? {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
          }
        : { protocolVersion: 2, capabilities: { grammarVersions: [3, 3] } },
  });
  if (direct) await next();
  const open = await next();
  if (!direct && !acp && typeof open.params?.threadId === "string")
    session = `fixture-${open.params.threadId}`;
  if (acp) {
    write({
      id: open.id,
      result: {
        sessionId: session,
        models: {
          currentModelId: "test",
          availableModels: [{ modelId: "test", name: "Test" }],
        },
      },
    });
    return { open, start: await next() };
  }
  if (!["thread/start", "thread/resume"].includes(open.method))
    throw new Error("Unexpected request");
  write({
    id: open.id,
    result: direct
      ? { thread: { id: session } }
      : { providerThreadId: session },
  });
  const start = await next();
  if (start.method !== "turn/start") throw new Error("Missing turn");
  if (direct) write({ id: start.id, result: { turn: { id: active } } });
  else if (!start.params.input.at(-1)?.text?.includes('"early":'))
    delta({ kind: "turn.open", providerTurnId: active });
  return { open, start };
}
const { open, start } = await begin();
const wire = JSON.stringify([open, start]);
const input =
  start.params?.input ?? start.params?.prompt ?? start.message?.content;
const text = typeof input === "string" ? input : input.at(-1)?.text;
if (typeof text !== "string") throw new Error("Missing input");
const tools = (open?.params.dynamicTools ?? []).map(
  (tool: { name: string }) => tool.name,
);
let sequence = 20;
async function call(
  args: unknown,
  overrides: Record<string, unknown> = {},
  early?: string,
) {
  const id = ++sequence;
  write({
    id,
    method: "item/tool/call",
    params: {
      threadId: direct ? session : open.params.threadId,
      providerThreadId: session,
      turnId: active,
      tool: "inf_control",
      callId: `tool-${id}`,
      arguments: args,
      ...overrides,
    },
  });
  if (early) {
    if (early === "withdraw")
      write({ method: "notifications/cancelled", params: { requestId: id } });
    if (early === "nested")
      delta({
        kind: "turn.open",
        providerTurnId: active,
        key: { parentRef: "unrelated" },
      });
    if (early === "input")
      delta({
        kind: "turn.open",
        providerTurnId: active,
        clientRequestId: "another",
      });
    if (early !== "expire" && early !== "boundary")
      delta({
        kind: "turn.open",
        providerTurnId: early === "match" ? active : "other",
      });
    if (early === "withdraw" || early === "boundary") return { ignored: true };
  }
  const reply = await next();
  if (reply.id !== id) throw new Error("Mismatched reply");
  const result = reply.result;
  const body = result.contentItems?.[0]?.text;
  return result.success ? JSON.parse(body) : { error: body ?? "rejected" };
}

async function once(command: unknown) {
  const first = await call(command);
  const retry = await call(command);
  if (!first.taskId || first.taskId !== retry.taskId)
    throw Error("Missing or repeated delivery");
  return first.taskId;
}

function finish(answer: string) {
  const stopReason = text.startsWith("test:")
    ? JSON.parse(text.slice(5)).stopReason
    : undefined;
  if (claude)
    write({
      type: "result",
      subtype: "success",
      session_id: session,
      stop_reason: stopReason,
      result: answer,
    });
  else if (acp) {
    write({
      method: "session/update",
      params: {
        sessionId: session,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: answer },
        },
      },
    });
    write({ id: start.id, result: { stopReason: stopReason ?? "end_turn" } });
  } else if (direct) {
    write({
      method: "item/agentMessage/delta",
      params: {
        threadId: session,
        turnId: active,
        itemId: "message",
        delta: answer,
      },
    });
    write({
      method: "turn/completed",
      params: { threadId: session, turn: { id: active, status: "completed" } },
    });
  } else
    delta(
      { kind: "item.textDelta", channel: "agentMessage", text: answer },
      { kind: "turn.boundary", status: "completed", stopReason },
    );
}

async function respond() {
  if (text === copy.introduction) return copy.initialAnswer;
  if (text === copy.verify) return copy.verified;
  if (text === copy.exchange) {
    await once({
      action: "start",
      title: copy.exchangeTitle,
      message: `${copy.askSection} 1`,
    });
    return copy.exchangeStarted;
  }
  for (let section = 1; section <= 12; section++) {
    if (text === `${copy.askSection} ${section}`) {
      await once({
        action: "reply",
        message: `${copy.checkedSection} ${section}`,
      });
      return copy.verified;
    }
    if (text === `${copy.checkedSection} ${section}`) {
      await once({
        action: "reply",
        message:
          section < 12
            ? `${copy.askSection} ${section + 1}`
            : copy.waitingMessage,
      });
      return section < 12 ? copy.nextSection : copy.waitingAnswer;
    }
  }
  if (text === copy.queue) {
    await once({
      action: "start",
      title: copy.waitingTitle,
      message: copy.waitingMessage,
    });
    for (let section = 1; section <= 12; section++)
      await once({
        action: "start",
        title: `${copy.section} ${section}`,
        message: copy.verify,
      });
    return copy.queued;
  }
  if (text === copy.stream) {
    const words = copy.streamAnswer.split(" ");
    const last = words.pop();
    for (const word of words) {
      delta({
        kind: "item.textDelta",
        channel: "agentMessage",
        text: `${word} `,
      });
      await Bun.sleep(85);
    }
    return last ?? "";
  }
  if (text === copy.create) {
    const renamed = await call({
      action: "rename",
      chat: "current",
      title: copy.renamed,
    });
    const pinned = await call({ action: "pin", chat: "current" });
    const proposal = {
      action: "create",
      title: copy.empty,
      provider: "claude-code",
      model: "extra",
    };
    const first = await call(proposal);
    const retry = await call(proposal);
    if (
      !renamed.chat?.id ||
      !pinned.chat?.pinned ||
      !first.chat?.id ||
      first.chat.id !== retry.chat?.id
    )
      throw Error("Chat action failed");
    return copy.created;
  }
  if (text === copy.delegate || text === graph.release) {
    const design = await once({
      action: "start",
      title: copy.design,
      project: copy.designProject,
      message: copy.designPrompt,
      provider: "claude-code",
      model: "extra",
    });
    const writing = await once({
      action: "start",
      title: copy.copy,
      project: copy.writingProject,
      message: copy.copyPrompt,
      provider: "pi",
      model: "test",
    });
    if (design === writing) throw Error("Duplicate task ID");
    if (text === graph.release) {
      await once({
        action: "start",
        title: copy.waitingTitle,
        message: copy.waitingMessage,
      });
      return graph.assigned;
    }
    return copy.work;
  }
  if (
    [
      copy.designPrompt,
      copy.copyPrompt,
      copy.clarification,
      copy.question,
      copy.designReport,
      copy.copyReport,
    ].includes(text)
  ) {
    const origin = wire.match(
      /task ([0-9a-f]{32}) came from Inf chat (chat\/[^ ]+)/,
    );
    const task = origin?.[1];
    const sender = origin?.[2];
    const { items } = await call({ action: "tasks" });
    if (
      !sender ||
      !task ||
      !items.some(
        (item: { taskId: string; chat: string }) =>
          item.taskId === task && item.chat === sender,
      )
    )
      throw Error("Missing host provenance");
    if (text === copy.designPrompt || text === copy.clarification) {
      if (!process.cwd().endsWith("/atlas-design"))
        throw Error("Worker left the design checkout");
      const followUp = text === copy.clarification;
      if (followUp !== (open.method === "thread/resume"))
        throw Error("Wrong worker session");
      if (
        (await once({
          action: "reply",
          message: followUp ? copy.designReport : copy.question,
          ...(followUp && { final: true }),
        })) !== task
      )
        throw Error("Answer changed tasks");
      return followUp ? copy.designAnswer : copy.asked;
    }
    if (text === copy.copyPrompt) {
      if (
        !process.cwd().endsWith("/atlas-writing") ||
        wire.includes(copy.clarification) ||
        wire.includes(copy.question)
      )
        throw Error("Other worker received private follow-up data");
      await Bun.sleep(350);
      if (
        (await once({
          action: "reply",
          message: copy.copyReport,
          final: true,
        })) !== task
      )
        throw Error("Wrong assignment");
      return copy.copyAnswer;
    }
    if (!process.cwd().endsWith("/atlas") || open.method !== "thread/resume")
      throw Error("Wrong coordinator session");
    if (text === copy.question) {
      if (
        (await once({ action: "reply", task, message: copy.clarification })) !==
        task
      )
        throw Error("Misdirected reply");
      return copy.answered;
    }
    return items.filter(
      (row: { incoming: boolean; status: string }) =>
        row.incoming && row.status !== "pending",
    ).length === 3
      ? copy.last
      : copy.first;
  }
  if (text === copy.branch || text === copy.archiveBranch) {
    const plan = await call({
      action: "start",
      title: copy.branchTitle,
      message:
        text === copy.archiveBranch
          ? copy.archiveBranchMessage
          : copy.branchMessage,
      worktree: "new:release-links",
      model: "extra",
    });
    if (plan.status !== "awaiting_confirmation")
      throw Error("Expected worktree review");
    return copy.branchReady;
  }
  if (
    [copy.branchMessage, copy.archiveBranchMessage, copy.branchAnswer].includes(
      text,
    )
  ) {
    if (!process.cwd().endsWith("-inf-release-links"))
      throw Error("Wrong working directory");
    if (text === copy.archiveBranchMessage) {
      await once({ action: "reply", message: copy.branchQuestion });
      return copy.branchWaiting;
    }
    if (text === copy.branchAnswer)
      await once({ action: "reply", message: copy.branchReport, final: true });
    return copy.branchComplete;
  }
  if (text === copy.branchQuestion) return copy.branchAsk;
  if (text === copy.branchContinue) {
    const { items } = await call({ action: "tasks" });
    const task = items.find(
      (item: { title: string }) => item.title === copy.branchTitle,
    )?.taskId;
    if (!task) throw Error("Missing worktree task");
    await once({ action: "reply", task, message: copy.branchAnswer });
    return copy.branchSent;
  }
  if (text === copy.branchReport) return copy.branchSummary;
  if (text === copy.waiting) {
    const task = await call({
      action: "start",
      title: copy.waitingTitle,
      message: copy.waitingMessage,
    });
    if (!task.taskId) throw Error("Expected task");
    return copy.waitingAnswer;
  }
  if (text.startsWith("test:")) {
    const scenario = JSON.parse(text.slice(5));
    if (scenario.checkWorker) {
      if (!wire.includes("You are a worker") || !wire.includes("final=true"))
        throw Error("Missing final report instructions");
      if (!scenario.fallback) {
        const tool = open.params.dynamicTools.find(
          (entry: { name: string }) => entry.name === "inf_control",
        );
        if (tool?.inputSchema.properties.final.type !== "boolean")
          throw Error("Missing final report field");
      }
    }
    if (scenario.failFirst && open?.method !== "thread/resume") process.exit(1);
    if (scenario.retryCommands && open?.method === "thread/resume") {
      scenario.commands = scenario.retryCommands;
      scenario.failAfter = false;
    }
    const marker = wire.match(/INF_CONTROL [a-f0-9]+ /)?.[0];
    if (scenario.fallback) {
      if (!marker) return "No fallback";
      return (
        (scenario.before ?? "") +
        marker +
        JSON.stringify(scenario.fallback) +
        (scenario.after ?? "")
      );
    }
    if (scenario.beforeCalls) await Bun.sleep(scenario.beforeCalls);
    const replies = [];
    for (const cmd of scenario.commands ?? [])
      replies.push(await call(cmd, scenario.overrides, scenario.early));
    if (scenario.failAfter) process.exit(1);
    if (scenario.gate) {
      // The test releases a real provider turn only after observing both
      // endpoints. Match worktrees::fixture::repository's canonical root.
      const repo = process.cwd();
      const root = dirname(repo);
      if (
        dirname(root) !== realpathSync("/tmp") ||
        !/^inf-[a-f0-9]{12}$/.test(basename(root)) ||
        basename(repo) !== "archive" ||
        !["worker", "owner", "sibling"].includes(scenario.gate)
      )
        throw Error("Unexpected test gate");
      const release = Bun.file(`../release-${scenario.gate}`);
      const deadline = Date.now() + 15000;
      while (!(await release.exists())) {
        if (Date.now() > deadline) throw Error("Missing release");
        await Bun.sleep(20);
      }
    }
    if (scenario.hold) await next();
    if (scenario.wait) await Bun.sleep(scenario.wait);
    return JSON.stringify({
      tools,
      replies,
      resumed: open?.method === "thread/resume",
      marker: !!marker,
    });
  }
  if (text === "wait" || text === copy.waitingMessage) {
    await next();
    return "stopped";
  }
  if (text === "fallback worker") {
    const marker = wire.match(/INF_CONTROL [a-f0-9]+ /)?.[0];
    if (!marker) throw new Error("Missing live instruction");
    return (
      marker + JSON.stringify({ action: "reply", message: "done fallback" })
    );
  }
  if (text === "fill queue") {
    // The coordinator is busy, and this turn occupies one of 64 slots.
    for (let id = 1; id < 64; id++)
      await once({ action: "reply", message: `queued ${id}` });
    const overflow = await call({ action: "reply", message: "overflow" });
    if (!overflow.error?.includes("busy")) throw Error("Queue limit lost");
    return "Queue full";
  }
  if (text.startsWith("cycle ")) {
    const [, step, mode] = text.split(" ");
    const n = Number(step);
    if (!Number.isInteger(n) || n < 0 || n > 24) throw Error("Unbounded cycle");
    if (n === 24) {
      if (mode === "final")
        await once({ action: "reply", message: "done final", final: true });
      return "Complete";
    }
    const denied = await call({
      action: "start",
      title: "Unexpected",
      message: "cycle 0",
    });
    if (!denied.error) throw new Error("Nested delegation");
    const reply = {
      action: "reply",
      message: `cycle ${n + 1}${mode === "final" ? " final" : ""}`,
    };
    const first = await call(reply);
    const retry = await call(reply);
    if (JSON.stringify(first) !== JSON.stringify(retry))
      throw new Error("Replay changed the result");
    return first.error
      ? "Limit reached"
      : JSON.stringify({ inputBytes: Buffer.byteLength(wire) });
  }
  if (text.startsWith("report ")) {
    if (
      tools.join(",") !== "inf_control" ||
      /"permissionMode":"(full|auto)"/.test(wire) ||
      process.env.INF_CODES_AGENT_RPC
    ) {
      throw new Error("Delegated turn inherited privileges");
    }
    const denied = await call({ action: "list" });
    if (!denied.error) throw new Error("Unrelated chats were exposed");
    const result = await call({
      action: "reply",
      message: `done ${text.slice(7)}`,
    });
    if (result.status !== "accepted") throw new Error("Report not accepted");
    return "Reported";
  }
  if (text.startsWith("done ")) return `Received ${text}`;
  if (text === "workspace")
    return process.cwd().split("/").at(-1) ?? "Missing workspace";
  return "Ready";
}

finish(await respond());
process.exit(0);
