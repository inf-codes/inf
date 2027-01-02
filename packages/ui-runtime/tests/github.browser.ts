import { expect, test } from "bun:test";
import { join } from "node:path";
import type { ProjectRepo, WorkItem } from "../../../plugins/github/model";
import manifest from "../../../plugins/github/plugin.json";
import type { WorkFilter } from "../../../plugins/github/work-filter";
import { desktopHarness } from "./browser";

const repositories: ProjectRepo[] = [
  {
    id: "p1",
    name: "inf.codes",
    path: "/Projects/inf.codes",
    repo: "studio/inf",
    workspaceId: "main",
  },
  {
    id: "p2",
    name: "Design System",
    path: "/Projects/atlas",
    repo: "studio/atlas",
    workspaceId: "ui",
  },
];

type Request = WorkFilter & {
  repos: string[];
  revision: string;
  after?: string;
};

function desktop(method: string, active?: ProjectRepo) {
  const identity = { deviceId: "Mac", nodeId: "node", networkId: "mesh" };
  const projects = [
    ...repositories,
    { id: "p3", name: "Local notes", path: "/Notes", workspaceId: "notes" },
  ];
  if (method === "network.list")
    return { ...identity, configured: false, peers: [] };
  if (method === "market.list") return { revision: 1, plugins: [] };
  if (method === "state.snapshot")
    return {
      identity,
      cursor: 1,
      viewsRevision: 1,
      projects: projects.map(({ id, name, path }) => ({ id, name, path })),
      workspaces: projects.map(({ id, path, workspaceId }) => ({
        id: workspaceId,
        path,
        projectId: id,
      })),
      chats: active
        ? [
            {
              id: "current",
              workspaceId: active.workspaceId,
              revision: 1,
              title: "Current chat",
            },
          ]
        : [],
      turns: [],
      messages: [],
      plugins: [
        {
          id: manifest.id,
          version: manifest.version,
          enabled: true,
          permissions: manifest.permissions,
        },
      ],
    };
  if (method === "views.list")
    return {
      revision: 1,
      views: [
        {
          id: manifest.id,
          unified: true,
          bundled: true,
          bundledVersion: manifest.version,
          enabled: true,
          required: false,
        },
      ],
    };
  return [];
}

test("GitHub keeps project filters, PR tabs, drafts and position across navigation and layout changes", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const project = button("Select project");
  const picker = page.getByPlaceholder("Search projects…");
  const requests: Request[] = [];
  const launches: unknown[] = [];
  const unexpected: string[] = [];
  let first: WorkItem;
  const pulls = [
    "Keep the editor open when switching chats",
    "Navigate the project picker with the keyboard",
    "Restore notification settings after reconnecting",
    "Show changed files for each worktree",
    "Synchronize custom themes across devices",
    "Use the active CLI account for GitHub requests",
    "Show the latest review for each pull request",
  ];
  const issue = "Files appear twice after reopening a project";
  const other = "Improve contrast in the component library";
  const shot = async (name: string) => {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, `github-${name}.png`),
        animations: "disabled",
      });
  };
  try {
    if (process.env.INF_UI_EVIDENCE) console.log("GitHub screenshots", home);
    await page.route(/^https?:/, (route) => route.abort());
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await connect(page, async (method, raw) => {
      const request = raw as {
        plugin: string;
        method: string;
        params: Request;
      };
      if (method !== "plugin.call" || request.plugin !== manifest.id)
        return desktop(method);
      switch (request.method) {
        case "status":
          return { configured: true, revision: "gh:abc" };
        case "projects":
          return { projects: repositories };
        case "work": {
          const args = request.params;
          requests.push(args);
          const titles = args.kind === "issue" ? [issue] : [other, ...pulls];
          const nodes = titles
            .map(
              (title, i): WorkItem => ({
                repo:
                  title === other ? repositories[1].repo : repositories[0].repo,
                id: `${args.kind}-${i}`,
                number: 73 - i,
                title,
                state: i < 4 ? "OPEN" : i === 5 ? "CLOSED" : "MERGED",
                updatedAt: new Date(
                  Date.now() - (1 + i * 6) * 3600000,
                ).toISOString(),
                author: i % 2 ? "alex" : "maya",
                reviewers: i % 2 ? ["maya"] : ["alex"],
                checks: i === 2 ? "PENDING" : "SUCCESS",
                mergeable: "MERGEABLE",
                draft: i === 3,
                commentCount: i,
                labels: [],
                assignees: [],
              }),
            )
            .filter(
              (row) =>
                args.repos.includes(row.repo) &&
                (args.state === "ANY" || args.state === row.state) &&
                row.title.toLowerCase().includes(args.query.toLowerCase()),
            );
          const offset = args.after === "older" ? 6 : 0;
          if (args.kind === "pr") first = nodes[0];
          return {
            nodes: nodes.slice(offset, offset + 6),
            next: nodes.length > offset + 6 ? "older" : null,
          };
        }
        case "detail":
          return {
            ...first,
            body: "## What changes\n\n- Preserve the active editor while switching chats.\n- Restore the previous scroll position and selection when the user returns.\n\n## Verification\n\nRun the browser suite with `bun test`. ![Preview](https://example.invalid/blocked.png)",
            chats: [],
            pull: {
              baseRefName: "main",
              headRefName: "editor",
              additions: 12,
              deletions: 8,
              changedFiles: 2,
              reviewers: ["maya"],
              checks: {
                total: 3,
                state: "SUCCESS",
                nodes: [
                  { name: "Quick checks", state: "SUCCESS" },
                  { name: "Desktop and mobile", state: "SUCCESS" },
                  { name: "Release", state: "SKIPPED" },
                ],
              },
              mergeable: "MERGEABLE",
            },
          };
        case "targets":
          return {
            workspaces: [
              { id: "other", path: "/Worktrees/editor" },
              { id: "main", path: "/Projects/inf.codes" },
            ],
            providers: [
              { id: "reviewer", name: "Reviewer" },
              { id: "inf.provider-freehand", name: "Freehand" },
            ],
            previous: {
              workspaceId: "other",
              providerId: "inf.provider-freehand",
            },
          };
        case "launch":
          launches.push(request.params);
          throw Error("Simulated launch failure");
        case "files":
          return {
            nodes: [
              request.params.after === "more-files"
                ? { path: "src/storage.ts", additions: 4, deletions: 4 }
                : { path: "src/editor.ts", additions: 8, deletions: 4 },
            ],
            next: request.params.after ? null : "more-files",
          };
        case "comments":
          return { nodes: [], next: null };
        default:
          unexpected.push(request.method);
          throw Error("Unexpected GitHub request");
      }
    });
    await button("GitHub").click();
    await page.getByText(other, { exact: true }).waitFor();
    expect(requests.at(-1)?.repos.slice().sort()).toEqual(
      repositories.map((p) => p.repo).sort(),
    );
    await project.click();
    await picker.waitFor();
    expect(await page.getByText("Local notes", { exact: true }).count()).toBe(
      0,
    );
    await picker.fill("atlas");
    await page
      .getByText(repositories[0].path, { exact: true })
      .waitFor({ state: "hidden" });
    await page.getByText(repositories[1].path, { exact: true }).click();
    await expect
      .poll(() => requests.at(-1)?.repos)
      .toEqual([repositories[1].repo]);
    await page
      .getByText(pulls[0], { exact: true })
      .waitFor({ state: "hidden" });
    await project.click();
    await page.getByText(repositories[0].path, { exact: true }).click();
    await page.getByText(pulls[0], { exact: true }).waitFor();
    expect(requests.at(-1)).toMatchObject({
      kind: "pr",
      state: "OPEN",
      repos: [repositories[0].repo],
      revision: "gh:abc",
    });
    const search = page.getByLabel("Search GitHub", { exact: true });
    await search.fill("is:pr is:open keyboard");
    await search.press("Enter");
    await expect.poll(() => requests.at(-1)?.query).toBe("keyboard");
    expect(await page.getByText("keyboard", { exact: true }).count()).toBe(0);
    await page
      .getByText(pulls[0], { exact: true })
      .waitFor({ state: "hidden" });
    await page.getByText(pulls[1], { exact: true }).waitFor();
    await search.fill("is:pr is:open");
    await search.press("Enter");
    await page.getByText(pulls[0], { exact: true }).waitFor();
    await button("Filters").click();
    await page.getByText("Any", { exact: true }).click();
    await page.getByText(pulls[4], { exact: true }).waitFor();
    expect(requests.at(-1)?.state).toBe("ANY");
    expect(await search.inputValue()).toBe("is:pr");
    expect(await page.getByText("Status:", { exact: true }).count()).toBe(0);
    const table = page.getByRole("table", { name: "Pull requests" });
    await table.getByRole("columnheader", { name: "Reviewers" }).waitFor();
    expect(await table.getByRole("button", { name: "Start" }).count()).toBe(6);
    await button("Next").click();
    await table.getByText(pulls[6], { exact: true }).waitFor();
    expect(requests.at(-1)?.after).toBe("older");
    await button("Projects").click();
    await page.getByLabel("Search project list").waitFor();
    await button("Issues").click();
    await page.getByText(issue, { exact: true }).waitFor();
    await search.fill("is:issue is:open Files");
    await button("PRs").click();
    expect(await search.inputValue()).toBe("is:pr");
    await table.getByText(pulls[6], { exact: true }).waitFor();
    expect(await button("2").getAttribute("aria-current")).toBe("page");
    await button("Previous").click();
    await table.getByText(pulls[0], { exact: true }).waitFor();
    await page.mouse.move(0, 0);
    await shot("desktop");
    await project.click();
    await picker.waitFor();
    await shot("picker");
    await picker.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await table.getByText(pulls[0], { exact: true }).click();
    await page.getByRole("heading", { name: "What changes" }).waitFor();
    await page.getByText("All checks passing").waitFor();
    expect(await page.locator(".gh-md img").count()).toBe(0);
    await shot("detail");
    const rail = page.getByRole("navigation", { name: "Tools" });
    const tool = (name: string) =>
      rail.getByRole("button", { name, exact: true });
    const github = page.getByRole("main", { name: "GitHub" });
    const comment = page.getByLabel("Write a comment");
    await comment.fill("Unsaved comment");
    await button("Files 2").click();
    await button("Load more").click();
    const secondFile = page.getByText("src/storage.ts", { exact: true });
    await secondFile.waitFor();
    await tool("Plugins").click();
    await page.getByRole("main", { name: "Plugins" }).waitFor();
    await tool("GitHub").click();
    await secondFile.waitFor();
    expect(await button("Files 2").getAttribute("aria-pressed")).toBe("true");
    await button("Conversation").click();
    expect(await comment.inputValue()).toBe("Unsaved comment");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await github.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await shot("detail-phone");
    // The Chats button clears page history, unlike switching to another tool.
    const offset = await github.evaluate((el) => {
      el.scrollTop = 90;
      return el.scrollTop;
    });
    expect(offset).toBeGreaterThan(0);
    await tool("Chats").click();
    await github.waitFor({ state: "hidden" });
    await tool("GitHub").click();
    await comment.waitFor();
    await expect.poll(() => github.evaluate((el) => el.scrollTop)).toBe(offset);
    await button("Checks 3").click();
    await page.getByText("Quick checks").filter({ visible: true }).waitFor();
    await button("Files 2").click();
    await page.getByText("src/editor.ts").waitFor();
    await secondFile.waitFor();
    await button("Conversation").click();
    expect(await comment.inputValue()).toBe("Unsaved comment");
    await page.setViewportSize({ width: 1440, height: 900 });
    await button("Back to results").click();
    expect(await search.inputValue()).toBe("is:pr");
    expect(await project.innerText()).toContain(repositories[0].name);
    // The chosen project takes precedence over a previously used worktree.
    // The user must still confirm before an agent receives any data.
    await table.getByRole("button", { name: "Start" }).first().click();
    await button("Confirm and start").waitFor();
    await page.getByText("Review pull request · studio/inf#72").waitFor();
    expect(await page.getByLabel("Workspace for studio/inf").inputValue()).toBe(
      "main",
    );
    const agent = page.getByLabel("Agent", { exact: true });
    expect(await agent.inputValue()).toBe("");
    expect(await button("Confirm and start").isDisabled()).toBe(true);
    await agent.selectOption("reviewer");
    await page.getByText("Start a read-only review").waitFor();
    await agent.selectOption("inf.provider-freehand");
    await page.getByText("Freehand can change files").waitFor();
    expect(await page.getByText("Start a read-only review").count()).toBe(0);
    expect(launches).toHaveLength(0);
    await button("Allow full access and start").click();
    await expect.poll(() => launches.length).toBe(1);
    expect(launches[0]).toMatchObject({
      providerId: "inf.provider-freehand",
      workspaceId: "main",
      confirmed: true,
      allowFullAccess: true,
    });
    await button("Back").click();
    await table.getByText(pulls[4], { exact: true }).waitFor();
    await page.mouse.move(0, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    const fits = () =>
      page
        .getByRole("main", { name: "GitHub" })
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            document.documentElement.scrollWidth <= window.innerWidth,
        );
    expect(await fits()).toBe(true);
    await shot("compact");
    await project.click();
    await picker.waitFor();
    await shot("compact-picker");
    await page.getByText("All projects", { exact: true }).click();
    await page.getByText(other, { exact: true }).waitFor();
    await page.getByText("Issues", { exact: true }).click();
    await page.getByText(issue, { exact: true }).waitFor();
    expect(requests.at(-1)?.kind).toBe("issue");
    expect(await fits()).toBe(true);
    await page.getByText("Projects", { exact: true }).click();
    await page.getByText(repositories[1].name, { exact: true }).waitFor();
    expect(await fits()).toBe(true);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 45000);

test("GitHub preloads the current project's open PRs once, reuses them on reopen and refreshes on demand", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const active = repositories[1];
  const calls: string[] = [];
  const queries: Request[] = [];
  const preloaded = ["status", "projects", "work"];
  const expected = {
    repos: [active.repo],
    kind: "pr",
    state: "OPEN",
    query: "",
    revision: "gh:abc",
  };
  const pull: WorkItem = {
    id: "atlas-1",
    repo: active.repo,
    number: 1,
    title: "Improve focus contrast",
    author: "maya",
    state: "OPEN",
    updatedAt: new Date().toISOString(),
    commentCount: 0,
    labels: [],
    assignees: [],
    reviewers: [],
    checks: null,
    mergeable: null,
    draft: false,
  };
  try {
    await page.route(/^https?:/, (route) => route.abort());
    await connect(page, async (method, raw) => {
      const request = raw as {
        plugin: string;
        method: string;
        params: Request;
      };
      if (method !== "plugin.call" || request.plugin !== manifest.id)
        return desktop(method, active);
      calls.push(request.method);
      if (request.method === "status")
        return { configured: true, revision: "gh:abc" };
      if (request.method === "projects") return { projects: repositories };
      if (request.method === "work") {
        queries.push(request.params);
        return { nodes: [{ ...pull }], next: null };
      }
      throw Error("Unexpected GitHub request");
    });

    // Neither hover nor a click should be required to start loading.
    await expect.poll(() => queries.length, { timeout: 7500 }).toBe(1);
    expect(queries[0]).toMatchObject(expected);
    expect(calls).toEqual(preloaded);
    const loaded = page.getByText(pull.title, { exact: true });
    await button("GitHub").click();
    await loaded.waitFor();
    await button("Back").click();
    await loaded.waitFor({ state: "hidden" });
    await button("GitHub").click();
    await loaded.waitFor();
    expect(calls).toEqual(preloaded);

    pull.title = "Improve keyboard focus on light backgrounds";
    await button("Refresh").click();
    await page.getByText(pull.title, { exact: true }).waitFor();
    expect(queries).toHaveLength(2);
    expect(queries[1]).toMatchObject(expected);
    expect(await loaded.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test("GitHub saves an inline token locally and never echoes a host error or forwards the secret", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const value = `fixture-${crypto.randomUUID()}`;
  const secret = { set: "github", key: "token", value, expectedRevision: 7 };
  const writes: object[] = [];
  const leaks: string[] = [];
  let saved = false;
  const visibleState = () =>
    page.evaluate(() =>
      JSON.stringify([document.body.textContent, localStorage, sessionStorage]),
    );
  try {
    await page.route(/^https?:/, (route) => route.abort());
    await connect(page, async (method, raw) => {
      if (method === "secrets.set") {
        writes.push(raw);
        if (writes.length === 1) throw Error(`Sensitive host message ${value}`);
        saved = true;
        return { set: "github", key: "token", configured: true, revision: 8 };
      }
      if (JSON.stringify(raw).includes(value)) leaks.push(method);
      const request = raw as { plugin: string; method: string };
      if (method !== "plugin.call" || request.plugin !== manifest.id)
        return desktop(method);
      if (request.method === "status")
        return saved
          ? { configured: true, revision: 8 }
          : { configured: false, revision: 7, unavailable: true };
      if (request.method === "projects") return { projects: [] };
      throw Error("Unexpected GitHub request");
    });
    const rail = page.getByRole("navigation", { name: "Tools" });
    const tool = (name: string) =>
      rail.getByRole("button", { name, exact: true });
    await tool("GitHub").click();
    await page.getByText("Use an access token", { exact: true }).click();
    const input = page.getByLabel("GitHub access token", { exact: true });
    const submit = page.getByRole("button", {
      name: "Save and connect",
      exact: true,
    });
    expect(await input.getAttribute("type")).toBe("password");
    await input.fill(`  ${value}  `);
    await submit.click();
    await page.getByRole("alert").waitFor();
    expect(writes).toEqual([secret]);
    expect(await visibleState()).not.toContain("Sensitive host message");
    expect(await visibleState()).not.toContain(value);
    await input.fill(value);
    await submit.click();
    await page.getByText(/Saved token/).waitFor();
    // A view with a password field must never follow the draft retention path.
    const connection = page.getByRole("button", {
      name: "Connection",
      exact: true,
    });
    await connection.click();
    await input.fill(value);
    await tool("Plugins").click();
    await page.getByRole("main", { name: "Plugins" }).waitFor();
    expect(
      await input.evaluateAll((fields) =>
        fields.every((field) => !(field as HTMLInputElement).value),
      ),
    ).toBe(true);
    await tool("GitHub").click();
    await connection.click();
    expect(await input.inputValue()).toBe("");
    expect(writes).toEqual([secret, secret]);
    expect(await visibleState()).not.toContain(value);
    expect(leaks).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
