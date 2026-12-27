import { isObject, type Json } from "@inf.codes/plugin-sdk";

type Section = "commands" | "usage" | "health";

interface Command {
  name: string;
  description: string;
  inputHint?: string;
}

export interface WindowUsage {
  label: string;
  usedPercent: number;
  resetsAt?: number;
  cost?: { used: number; limit: number };
}

type Report =
  | { kind: "unsupported" | "failed" }
  | { kind: "commands"; commands: Command[] }
  | {
      kind: "health" | "usage";
      status: string;
      plan?: string;
      installed?: string;
      minimum?: string;
      canUpdate?: boolean;
      canInstall?: boolean;
      windows?: WindowUsage[];
    };

function label(value: Json | undefined) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function readWindows(rows: Json | undefined) {
  const values: WindowUsage[] = [];
  if (!Array.isArray(rows)) return values;
  for (const row of rows) {
    if (
      !isObject(row) ||
      typeof row.label !== "string" ||
      typeof row.usedPercent !== "number" ||
      !Number.isFinite(row.usedPercent)
    )
      continue;
    const reset = Date.parse(label(row.resetsAt) ?? "");
    const cost = row.cost;
    values.push({
      label: row.label,
      usedPercent: row.usedPercent,
      ...(Number.isFinite(reset) && { resetsAt: reset }),
      ...(isObject(cost) &&
        typeof cost.usedUsdCents === "number" &&
        typeof cost.limitUsdCents === "number" &&
        Number.isSafeInteger(cost.usedUsdCents) &&
        Number.isSafeInteger(cost.limitUsdCents) &&
        cost.usedUsdCents >= 0 &&
        cost.limitUsdCents >= 0 && {
          cost: {
            used: cost.usedUsdCents / 100,
            limit: cost.limitUsdCents / 100,
          },
        }),
    });
  }
  return values;
}

// Explicitly pick public fields. A provider's account details and arbitrary
// status messages never become text, commands or links in the interface.
export function readReport(kind: Section, value: Json): Report {
  if (kind === "commands") {
    if (!Array.isArray(value)) return { kind: "failed" };
    const commands = new Map<string, Command>();
    for (const row of value) {
      if (!isObject(row) || typeof row.name !== "string" || !row.name.trim())
        continue;
      const name = row.name.startsWith("/") ? row.name : `/${row.name}`;
      commands.set(name, {
        name,
        description: label(row.description) ?? "",
        inputHint: label(row.inputHint),
      });
    }
    return { kind, commands: [...commands.values()] };
  }
  if (!isObject(value)) return { kind: "failed" };
  if (value.supported === false) return { kind: "unsupported" };
  const result = value[kind];
  if (value.supported !== true || !isObject(result)) return { kind: "failed" };
  const valid =
    kind === "health"
      ? [
          "ready",
          "expired",
          "unauthenticated",
          "unsupported_version",
          "not_installed",
          "unknown",
        ]
      : ["ok", "expired", "unauthenticated", "not_installed", "error"];
  const status = valid.find((item) => item === result.status) ?? "unknown";
  const plan = label(result.planLabel);
  return kind === "health"
    ? {
        kind,
        status,
        plan,
        installed: label(result.installedVersion),
        minimum: label(result.minimumSupportedVersion),
        canUpdate: result.canUpdate === true,
        canInstall: result.canInstall === true,
      }
    : { kind, status, plan, windows: readWindows(result.windows) };
}
