import { expect, test } from "bun:test";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("chat switches restore command groups, their children, tool and diff choices only in the original conversation", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const chats = ["Sandbox", "Review"].map((title) => ({
    id: title,
    workspaceId: "workspace",
    title,
    revision: 1,
    archived: false,
  }));
  const patch = "@@ -1 +1 @@\n-old\n+updated";
  const answer = (name: string) =>
    [`${name} answer`, "", "```diff", patch, "```"].join("\n");
  // Deliberately reuse provider IDs across chats and machines.
  const snapshot: Snapshot = {
    identity: { networkId: "mesh", nodeId: "node", deviceId: "desktop" },
    cursor: 1,
    projects: [{ id: "repo", path: "/test", name: "Test" }],
    workspaces: [{ id: "workspace", projectId: "repo", path: "/test" }],
    chats,
    plugins: [],
    turns: chats.map(({ id }) => ({
      chatId: id,
      id: "turn",
      status: "completed",
      providerId: "provider",
      activities: [
        {
          id: "solo",
          kind: "Command",
          title: "git status",
          detail: "One file",
        },
        {
          id: "tool",
          kind: "Tool",
          title: "Inspect / files",
          tool: "Inspect",
          detail: "Notes checked",
          startedAt: 1000,
          endedAt: 1050,
        },
        {
          id: "build",
          kind: "Command",
          title: "bun run build",
          detail: "Build done",
        },
        {
          id: "test",
          kind: "Command",
          title: "bun test",
          detail: "Tests passed",
        },
        {
          id: "patch",
          kind: "Changes",
          title: "code.ts",
          paths: ["code.ts"],
          detail: `code.ts\n${patch}`,
        },
      ],
    })),
    messages: chats.map(({ id }) => ({
      id: "response",
      chatId: id,
      turnId: "turn",
      role: "assistant",
      text: answer(id),
    })),
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const log = page.getByRole("log", { name: "Messages" });
  const toggle = (selector: string) =>
    log.locator(selector).locator("button[aria-expanded]").first();
  const solo = toggle("[data-activity=solo]");
  const tool = toggle("[data-activity=tool]");
  const group = toggle("[data-commands]");
  const nested = toggle("[data-activity=build]");
  const sibling = toggle("[data-activity=test]");
  const change = toggle("[data-patch]");
  const markdown = toggle("[data-slot=reply-code]");
  const controls = [solo, tool, group, change, markdown];
  const choices = () =>
    Promise.all(controls.map((el) => el.getAttribute("aria-expanded")));
  const expanded = controls.map(() => "true");
  const closed = controls.map(() => "false");
  try {
    await connect(page, async (method, raw) => {
      if (method === "state.snapshot") return snapshot;
      if (method === "events.list")
        return (raw as { after: number }).after === snapshot.cursor
          ? []
          : [{ seq: snapshot.cursor }];
      if (method === "network.list")
        return {
          ...snapshot.identity,
          configured: false,
          owner: false,
          peers: [],
        };
      if (
        method === "plugin.call" &&
        (raw as { method: string }).method === "queued"
      )
        return [];
      throw Error("Unavailable");
    });
    await log.getByText("Review answer").waitFor();
    expect(await choices()).toEqual(closed);
    expect((await tool.innerText()).match(/Inspect/g)).toHaveLength(1);
    expect(await tool.innerText()).not.toContain("0:00");
    await group.click();
    const first = await nested.boundingBox();
    const second = await sibling.boundingBox();
    if (!first || !second) throw Error("Missing command rows");
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    await group.click();
    for (const control of controls) await control.click();
    await nested.press("Enter");
    await button("Sandbox").click();
    await log.getByText("Sandbox answer").waitFor();
    expect(await choices()).toEqual(closed);
    await button("Review").click();
    await log.getByText("Review answer").waitFor();
    expect(await choices()).toEqual(expanded);
    expect(await nested.getAttribute("aria-expanded")).toBe("true");
    expect(await sibling.getAttribute("aria-expanded")).toBe("false");
    await group.click();
    await change.click();
    await button("Sandbox").click();
    await log.getByText("Sandbox answer").waitFor();
    await button("Go back").click();
    await log.getByText("Review answer").waitFor();
    expect(await choices()).toEqual(["true", "true", "false", "false", "true"]);
    await group.click();
    expect(await nested.getAttribute("aria-expanded")).toBe("true");
    // A replacement snapshot can reuse every ID, including chat and turn.
    for (const nodeId of ["other", "node"]) {
      snapshot.identity.nodeId = nodeId;
      snapshot.messages[1].text = answer(nodeId);
      snapshot.cursor++;
      await log.getByText(`${nodeId} answer`).waitFor();
      expect(await choices()).toEqual(
        nodeId === "other" ? closed : ["true", "true", "true", "false", "true"],
      );
    }
    // A later snapshot can group a command the user originally opened alone.
    snapshot.turns[1].activities?.splice(1, 0, {
      id: "later",
      kind: "Command",
      title: "git diff",
      detail: "Updated file",
    });
    snapshot.cursor++;
    await log.locator("[data-commands]").nth(1).waitFor();
    expect(await group.getAttribute("aria-expanded")).toBe("true");
    expect(await solo.getAttribute("aria-expanded")).toBe("true");
    expect(
      await toggle("[data-activity=later]").getAttribute("aria-expanded"),
    ).toBe("false");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
