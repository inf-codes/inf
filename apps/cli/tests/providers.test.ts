import { expect, mock, test } from "bun:test";
import type { Json } from "@inf.codes/plugin-sdk/rpc";
import { providerCommand } from "../src/providers";

const providers = [
  { id: "acp-omp", name: "omp", enabled: true, available: false },
  { id: "claude-code", name: "Claude Code", enabled: false, available: true },
  { id: "codex", name: "Codex", enabled: true, available: true },
];
const model = {
  id: "test",
  name: "Test",
  default: true,
  efforts: ["low", "high"],
  serviceTiers: ["fast"],
};
const invoke = mock(
  async (
    _plugin: string,
    method: string,
    _payload?: Json,
    _target?: string,
  ): Promise<Json> => {
    if (method === "list") return providers;
    if (method === "models") return [model];
    return true;
  },
);

test("provider catalog hides disabled entries unless requested", async () => {
  const active = await providerCommand(invoke, "list", undefined);
  expect(active).toHaveLength(2);
  expect(
    await providerCommand(invoke, "list", undefined, { all: true }),
  ).toHaveLength(3);
  await expect(providerCommand(invoke, "list", "codex")).rejects.toThrow();
});
test("model discovery and changes are routed to the selected node", async () => {
  const options = { target: "server" };
  const rows = await providerCommand(invoke, "models", undefined, options);
  expect(invoke).toHaveBeenLastCalledWith(
    "providers",
    "models",
    { id: "codex" },
    "server",
  );
  expect(rows).toEqual([
    {
      ...model,
      model: model.id,
      displayName: model.name,
      supportedReasoningEfforts: model.efforts,
      supportedServiceTiers: model.serviceTiers,
      isDefault: true,
    },
  ]);
  await providerCommand(invoke, "disable", "acp-omp", options);
  expect(invoke).toHaveBeenLastCalledWith(
    "providers",
    "disable",
    { id: "acp-omp" },
    "server",
  );
});
test("maintenance queries stay bound to the selected host", async () => {
  for (const method of ["usage", "commands", "health"]) {
    await providerCommand(invoke, method, "claude-code", { target: "laptop" });
    expect(invoke).toHaveBeenLastCalledWith(
      "providers",
      method,
      { id: "claude-code" },
      "laptop",
    );
  }
});
test("provider aliases cannot smuggle an action or a launch command", async () => {
  const call = mock(async () => null);
  for (const args of [
    ["models", "../codex"],
    ["send", "codex"],
    ["disable", undefined],
  ] as const) {
    await expect(providerCommand(call, args[0], args[1])).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
});
