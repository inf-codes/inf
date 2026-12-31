import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  newProfile,
  productionCatalog,
  root,
  start,
} from "../../../apps/core/tests/harness";
import { buildServer, readPlugin } from "../../plugin-sdk/build";
import { desktopHarness } from "./browser";

// Real CLI protocol and session files. Route only the Responses API to a
// local fixture, without inheriting any CLI credentials, user config or MCPs.
const codex = process.env.INF_TEST_CODEX ?? "";
test.skipIf(!codex)(
  "installed Codex recovers a rejected first turn, resumes and runs a selected plugin skill",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const profile = newProfile();
    const repo = join(home, "sample");
    expect(Bun.spawnSync(["git", "init", "--quiet", repo]).exitCode).toBe(0);
    const prompts: string[] = [];
    const example = join(root, "examples/chat-search");
    const { server } = await readPlugin(example);
    const catalog = join(home, "plugins.json");
    await Bun.write(
      catalog,
      JSON.stringify([
        ...(await Bun.file(productionCatalog).json()),
        await buildServer(example, server),
      ]),
    );
    const skillOutputs: string[] = [];
    let advertised: string | undefined;
    let userSkill = false;
    const endpoint = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname !== "/v1/responses")
          return new Response(null, { status: 404 });
        const data = await request.json();
        const skill = data.tools?.find((item: { name?: string }) =>
          item.name?.startsWith("inf_skill_find_"),
        );
        for (const item of data.input) {
          if (
            item.type === "function_call_output" &&
            item.call_id === "call_search"
          )
            skillOutputs.push(JSON.stringify(item.output));
          if (
            item.role === "user" &&
            JSON.stringify(item.content).includes(
              "Use the bound tool to search chat titles",
            )
          )
            userSkill = true;
        }
        const last = data.input
          .filter((i: { role: string }) => i.role === "user")
          .at(-1)
          ?.content.at(-1)?.text;
        prompts.push(last);
        const text =
          prompts.length === 3
            ? JSON.stringify({ reply: "Try the next step", title: "A task" })
            : "Local response " + prompts.length;
        const search = skill && !advertised;
        if (search) advertised = skill.name;
        const item = search
          ? {
              id: "fc_search",
              type: "function_call",
              call_id: "call_search",
              name: advertised,
              arguments: JSON.stringify({ query: "Skill test" }),
            }
          : {
              id: "msg_" + prompts.length,
              type: "message",
              role: "assistant",
              phase: "final_answer",
              status: "completed",
              content: [{ type: "output_text", text, annotations: [] }],
            };
        const response = {
          id: "resp_" + prompts.length,
          object: "response",
          model: "gpt-5",
          created_at: Math.floor(Date.now() / 1000),
          status: "completed",
          output: [item],
        };
        const frames = [
          {
            type: "response.created",
            response: { ...response, status: "in_progress", output: [] },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: search
              ? { ...item, arguments: "" }
              : { ...item, status: "in_progress", content: [] },
          },
          ...(search
            ? []
            : [
                {
                  type: "response.output_text.delta",
                  item_id: item.id,
                  output_index: 0,
                  content_index: 0,
                  delta: text,
                },
              ]),
          { type: "response.output_item.done", output_index: 0, item },
          { type: "response.completed", response },
        ];
        return new Response(
          frames
            .map(
              (event) =>
                "event: " +
                event.type +
                "\ndata: " +
                JSON.stringify(event) +
                "\n\n",
            )
            .join(""),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    });
    const env = { HOME: home, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" };
    await Bun.write(
      join(home, ".codex/config.toml"),
      `model="gpt-5"
model_provider="fixture"
[model_providers.fixture]
name="Test"
base_url="http://127.0.0.1:${endpoint.port}/v1"
wire_api="responses"
`,
    );
    let core = start(profile, catalog, env);
    try {
      const { chat } = await core.plugin("inf.projects", "open", {
        path: repo,
        title: "Recover this chat",
      });
      await core.stop();
      const db = new Database(
        join(profile, "plugins/inf.provider-codex/data.sqlite"),
      );
      db.query("INSERT INTO _values VALUES('chat',?,'threadId',?,1)").run(
        chat.id,
        JSON.stringify("01a2c9b6-263b-74b3-b488-e3eee3fc9e35"),
      );
      db.close();
      core = start(profile, catalog, env);
      const page = browser.pages()[0];
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await connect(page, core.call);
      await button("Settings").click();
      const settings = page.getByRole("main", { name: "Settings" });
      const section = settings.getByRole("region", { name: "Codex" });
      const mark = section.locator('[data-slot="provider-icon"]').first();
      await mark.waitFor();
      expect((await mark.boundingBox())?.width).toBe(16);
      expect((await section.boundingBox())?.height).toBeLessThan(112);
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({
          path: join(home, "provider-list.png"),
          animations: "disabled",
        });
      await section.getByRole("button", { name: "Configure Codex" }).click();
      await section.getByLabel("Executable path").fill(codex);
      await section.getByRole("button", { name: "Connect & check" }).click();
      await section
        .getByRole("button", { name: "Check connection" })
        .waitFor({ timeout: 30000 });
      await settings
        .getByRole("combobox", { name: "Default provider" })
        .click();
      await page.getByRole("option", { name: "Codex", exact: true }).click();
      await settings
        .getByRole("combobox", { name: "Default provider" })
        .filter({ hasText: "Codex" })
        .waitFor();
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({
          path: join(home, "provider-settings.png"),
          animations: "disabled",
        });
      await button("Close settings").click();
      await button("Read only").waitFor();
      const input = page.getByRole("textbox", { name: "Message", exact: true });
      for (const [index, text] of ["123", "Follow up"].entries()) {
        await input.fill(text);
        await button("Send message").click();
        await page
          .getByText("Local response " + (index + 1), { exact: true })
          .waitFor({ timeout: 15000 });
        await button("Stop").waitFor({ state: "detached" });
      }
      const snapshot = await core.call("state.snapshot");
      expect(snapshot.turns.map((t: { status: string }) => t.status)).toEqual([
        "completed",
        "completed",
      ]);
      expect(snapshot.messages.map((m: { text: string }) => m.text)).toEqual([
        "123",
        "Local response 1",
        "Follow up",
        "Local response 2",
      ]);
      expect(prompts).toEqual(["123", "Follow up"]);
      expect(errors).toEqual([]);
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({ path: join(home, "codex-response.png") });
      // Only a deliberate opt-in can make a separate ephemeral request.
      const turnId = snapshot.turns.at(-1).id;
      const assist = () =>
        core.plugin("inf.provider-codex", "assist", { turnId });
      expect((await assist()).status).toBe("off");
      await core.plugin("inf.provider-codex", "configureAssist", {
        enabled: true,
        titles: false,
        limit: 4000,
        expectedRevision: 0,
      });
      let result = await assist();
      for (let i = 0; i < 60 && result.status === "pending"; i++) {
        await Bun.sleep(200);
        result = await assist();
      }
      if (result.status !== "ready")
        console.log(
          "Assist jobs",
          (await core.call("jobs.list", { plugin: "inf.provider-codex" })).runs,
        );
      expect(result).toEqual({
        status: "ready",
        suggestion: "Try the next step",
      });
      expect(await assist()).toEqual(result);
      expect(prompts).toHaveLength(3);
      expect(prompts[2]).toContain("Follow up");
      expect((await core.call("state.snapshot")).messages).toEqual(
        snapshot.messages,
      );
      // Fork through the earlier completed turn on the installed server. An
      // independent prompt must not append to the original thread.
      const fork = await core.conversation("fork", {
        chatId: chat.id,
        turnId: snapshot.turns[0].id,
        operationId: "one-fork",
      });
      const plan = await core.conversation("send", {
        chatId: fork.id,
        providerId: "inf.provider-codex",
        text: "Branch plan",
        operationId: "one-plan",
        promptMode: "plan",
        effort: "medium",
        model: "gpt-5",
      });
      await core.waitFor(plan.id, "completed");
      expect(
        (await core.conversation("history", { chatId: fork.id })).map(
          (row: { text: string }) => row.text,
        ),
      ).toEqual(["123", "Local response 1", "Branch plan", "Local response 4"]);
      expect(await core.conversation("history", { chatId: chat.id })).toEqual(
        snapshot.messages,
      );
      expect(prompts[3]).toBe("Branch plan");
      expect(userSkill).toBe(false);
      expect(advertised).toBeUndefined();
      const { chat: skillChat } = await core.plugin("inf.projects", "open", {
        path: repo,
        title: "Skill test",
      });
      const text = "$example.chats:find Skill test";
      const lookup = await core.conversation("send", {
        chatId: skillChat.id,
        providerId: "inf.provider-codex",
        text,
        operationId: "search",
      });
      await core.waitFor(lookup.id, "completed");
      expect(userSkill).toBe(true);
      expect(advertised).toMatch(/^inf_skill_find_/);
      expect(skillOutputs).toHaveLength(1);
      expect(skillOutputs[0]).toContain("Skill test");
      expect(
        (await core.conversation("history", { chatId: skillChat.id }))[0].text,
      ).toBe(text);
      if (process.env.INF_UI_EVIDENCE)
        console.log("App Server protocol evidence", home);
    } catch (e) {
      console.log(
        "Turn diagnostics",
        (await core.call("state.snapshot")).turns,
      );
      throw e;
    } finally {
      await browser.close();
      await core.stop();
      endpoint.stop(true);
    }
  },
  70000,
);
