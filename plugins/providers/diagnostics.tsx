import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@inf.codes/ui/components/tabs";
import { LoaderCircle, RotateCw } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useComputers } from "../devices/display";

const sections = ["health", "usage", "commands"] as const;
type Section = (typeof sections)[number];

interface Command {
  name: string;
  description: string;
  inputHint?: string;
}

interface WindowUsage {
  label: string;
  usedPercent: number;
  resetsAt?: number;
  cost?: { used: number; limit: number };
}

type Report =
  | { kind: "unsupported" | "failed" | "loading" }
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

function Commands({ items }: { items: Command[] }) {
  const { t } = useTranslation("providers");
  const [query, setQuery] = useState("");
  const found = items.filter(({ name, description }) =>
    `${name} ${description}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (!items.length) return <p>{t("info.emptyCommands")}</p>;
  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label={t("info.search")}
        placeholder={t("info.search")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="h-10 text-base sm:h-8 sm:text-(length:--text-ui)"
      />
      {!found.length && <p role="status">{t("noMatches")}</p>}
      <ul className="max-h-[min(42dvh,18rem)] divide-y overflow-y-auto overscroll-contain">
        {found.map(({ name, inputHint, description }) => (
          <li key={name} className="space-y-1 py-2">
            <code>
              {name}
              {inputHint && (
                <span className="text-muted-foreground"> {inputHint}</span>
              )}
            </code>
            {description && (
              <p className="text-muted-foreground">{description}</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Limits({ windows }: { windows: WindowUsage[] }) {
  const { t, i18n } = useTranslation("providers");
  if (!windows.length) return <p>{t("info.noWindows")}</p>;
  const usd = new Intl.NumberFormat(i18n.language, {
    style: "currency",
    currency: "USD",
  });
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const time = new Intl.DateTimeFormat(i18n.language, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <ul className="space-y-4">
      {windows.map(({ label, usedPercent, resetsAt, cost }) => (
        <li className="space-y-1.5" key={JSON.stringify([label, resetsAt])}>
          <div className="flex items-center justify-between gap-2">
            <span>{label}</span>
            <span className="shrink-0 tabular-nums">
              {t("info.used", { percent: percent.format(usedPercent / 100) })}
            </span>
          </div>
          <progress
            className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted accent-foreground [&::-moz-progress-bar]:bg-foreground [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-foreground"
            aria-label={label}
            max={100}
            value={Math.max(0, Math.min(100, usedPercent))}
          />
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {resetsAt !== undefined && (
              <span>{t("info.reset", { date: time.format(resetsAt) })}</span>
            )}
            {cost && (
              <span>
                {usd.format(cost.used)} / {usd.format(cost.limit)}
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ReportView({ report }: { report: Report }) {
  const { t } = useTranslation("providers");
  if (report.kind === "commands") return <Commands items={report.commands} />;
  if (report.kind !== "health" && report.kind !== "usage")
    return (
      <p role={report.kind === "failed" ? "alert" : "status"}>
        {t(`info.${report.kind}`)}
      </p>
    );
  return (
    <div className="space-y-3">
      <p className="font-medium">
        {t(`info.state.${report.status}`)}
        {report.plan && (
          <span className="font-normal text-muted-foreground">
            {" "}
            · {report.plan}
          </span>
        )}
      </p>
      {report.kind === "usage" && report.status === "ok" && (
        <Limits windows={report.windows ?? []} />
      )}
      {report.kind === "health" && (
        <div className="space-y-1 text-muted-foreground">
          {report.installed && (
            <p>{t("info.installed", { version: report.installed })}</p>
          )}
          {report.minimum && (
            <p>{t("info.minimum", { version: report.minimum })}</p>
          )}
          {report.canUpdate && <p>{t("info.update")}</p>}
          {report.canInstall && <p>{t("info.install")}</p>}
        </div>
      )}
    </div>
  );
}

export function Diagnostics({
  children,
  dispatch,
  nodeId,
  id,
}: {
  children: ReactNode;
  dispatch: Dispatch;
  nodeId: string;
  id: string;
}) {
  const { t } = useTranslation("providers");
  const computer = useComputers();
  const [reports, setReports] = useState<Partial<Record<Section, Report>>>({});
  const pending = useRef(new Set<Section>());

  async function load(section: Section, refresh = false) {
    if (pending.current.has(section) || (!refresh && reports[section])) return;
    pending.current.add(section);
    const update = (next: Report) =>
      setReports((previous) => ({ ...previous, [section]: next }));
    update({ kind: "loading" });
    try {
      const result = await dispatch(nodeId, {
        plugin: "providers",
        action: section,
        payload: { id },
      });
      update(readReport(section, result));
    } catch {
      update({ kind: "failed" });
    } finally {
      pending.current.delete(section);
    }
  }
  return (
    <Tabs
      defaultValue="models"
      className="gap-3"
      onValueChange={(selected) => {
        const section = sections.find((item) => item === selected);
        if (section) void load(section);
      }}
    >
      <TabsList
        className="h-11 max-w-full justify-start overflow-x-auto sm:h-9"
        aria-label={t("info.title")}
      >
        {["models", ...sections].map((section) => (
          <TabsTrigger
            key={section}
            value={section}
            className="shrink-0 flex-auto px-1.5 text-xs sm:px-2.5"
          >
            {t(section === "models" ? "models" : `info.${section}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="models" keepMounted>
        {children}
      </TabsContent>
      {sections.map((section) => {
        const report = reports[section] ?? { kind: "loading" };
        const Icon = report.kind === "loading" ? LoaderCircle : RotateCw;
        return (
          <TabsContent
            key={section}
            value={section}
            className="text-(length:--text-ui) [overflow-wrap:anywhere]"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {t(`info.${section}`)} · {computer(nodeId).label}
              </span>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="size-10 sm:size-8"
                disabled={report.kind === "loading"}
                aria-label={t("info.refresh")}
                title={t("info.refresh")}
                onClick={() => void load(section, true)}
              >
                <Icon
                  className={
                    report.kind === "loading" ? "motion-safe:animate-spin" : ""
                  }
                  aria-hidden="true"
                />
              </Button>
            </div>
            <ReportView report={report} />
          </TabsContent>
        );
      })}
    </Tabs>
  );
}
