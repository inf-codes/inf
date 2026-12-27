import { expect, test } from "bun:test";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acpCommand, parseRegistry } from "../src/acp";

const agent = {
  id: "test-agent",
  name: "Test Agent",
  version: "1.2.3",
  distribution: {
    npx: {
      package: "@example/test-agent@1.2.3",
      args: ["acp"],
      env: { TEST_MODE: "1" },
    },
  },
};
const catalog = (next = agent) => ({ version: "1.0.0", agents: [next] });
const response = async () => Response.json(catalog());
const offline = async () => {
  throw Error("offline");
};
const fixture = () => mkdtemp(join(tmpdir(), "inf-acp-"));

test("the registry accepts pinned npx and uvx packages but no arbitrary executable", () => {
  const items = parseRegistry({
    version: "1.0.0",
    agents: [
      agent,
      {
        ...agent,
        id: "python",
        distribution: { uvx: { package: "my-agent==1.2.3" } },
      },
      { ...agent, id: "binary", distribution: { binary: {} } },
      {
        ...agent,
        id: "bad-package",
        distribution: { npx: { package: "--help@1.2.3" } },
      },
      {
        ...agent,
        id: "redirect",
        distribution: { npx: { package: "https://example.test/agent@1.2.3" } },
      },
      {
        ...agent,
        id: "unversioned",
        distribution: { npx: { package: "agent@latest" } },
      },
      {
        ...agent,
        id: "override",
        distribution: {
          npx: { package: "agent@1.2.3", env: { PATH: "/usr/bin" } },
        },
      },
    ],
  });
  expect(items[0].defaults).toMatchObject({
    command: "bun",
    args: ["x", "@example/test-agent@1.2.3", "acp"],
  });
  expect(items[1].defaults).toMatchObject({
    command: "uvx",
    args: ["my-agent==1.2.3"],
  });
  expect(items.slice(2).every((a) => a.defaults === null)).toBe(true);
  expect(() =>
    parseRegistry({ version: "1.0.0", agents: [agent, agent] }),
  ).toThrow("Duplicate");
});

test("approval is local, cache survives network errors and removal works offline", async () => {
  const home = await fixture();
  const file = Bun.file(join(home, "acp-agents.json"));
  await expect(acpCommand(home, "add", agent.id, {}, response)).rejects.toThrow(
    "--yes",
  );
  expect(await file.exists()).toBeFalse();
  expect(
    await acpCommand(home, "registry", undefined, { refresh: true }, offline),
  ).toMatchObject({ stale: true });
  await acpCommand(home, "add", agent.id, { yes: true }, offline);
  expect((await file.json()).agents[0].command).toBe("bun");
  if (process.platform !== "win32")
    expect((await stat(file.name as string)).mode & 0o777).toBe(0o600);
  await acpCommand(home, "remove", agent.id, {}, offline);
  expect((await Bun.file(join(home, "acp-agents.json")).json()).agents).toEqual(
    [],
  );
});

test("a registry update retains custom edits and never takes over a manual entry", async () => {
  const home = await fixture();
  const path = join(home, "acp-agents.json");
  await acpCommand(home, "add", agent.id, { yes: true }, response);
  const state = await Bun.file(path).json();
  state.agents[0].displayName = "Personal";
  await Bun.write(path, JSON.stringify(state));
  const updated = {
    ...agent,
    version: "2.0.0",
    distribution: {
      npx: { ...agent.distribution.npx, package: "@example/test-agent@2.0.0" },
    },
  };
  const update = async () => Response.json(catalog(updated));
  await acpCommand(home, "add", agent.id, { yes: true, refresh: true }, update);
  expect((await Bun.file(path).json()).agents[0]).toMatchObject({
    displayName: "Personal",
    args: ["x", "@example/test-agent@2.0.0", "acp"],
  });
  await Bun.write(path, JSON.stringify({ agents: state.agents }));
  await expect(
    acpCommand(home, "add", agent.id, { yes: true }, offline),
  ).rejects.toThrow("custom agent");
});

test("failed downloads never erase existing ACP configuration", async () => {
  const home = await fixture();
  const config = Bun.file(join(home, "acp-agents.json"));
  const content = JSON.stringify({ agents: [] });
  await Bun.write(config, content);
  await expect(
    acpCommand(home, "add", agent.id, { yes: true }, offline),
  ).rejects.toThrow("offline");
  expect(await config.text()).toBe(content);
});
