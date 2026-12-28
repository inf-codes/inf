import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Plugin,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronRight,
  FolderOpen,
  HardDrive,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useComputers } from "../devices/display";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { formatSize, readUsage, type Usage } from "./model";

// Each pair keeps at least 3:1 contrast across the custom theme's card range.
function categoryColor(key: Usage["rows"][number]["key"]) {
  switch (key) {
    case "attachments":
      return "bg-[#104ba3] dark:bg-[#77aeff]";
    case "artifacts":
      return "bg-[#024232] dark:bg-[#71d1ab]";
    case "images":
      return "bg-[#693282] dark:bg-[#c993d5]";
    case "browser":
      return "bg-[#724000] dark:bg-[#ebb157]";
    case "history":
    case "text":
      return "bg-[#761022] dark:bg-[#ee857f]";
    case "database":
      return "bg-[#07566e] dark:bg-[#64b9d6]";
    default:
      return "bg-[#4d4d4d] dark:bg-[#a8a8a8]";
  }
}

function OpenFolder() {
  const { t } = useTranslation("storage");
  const [status, setStatus] = useState<"opening" | "failed" | null>(null);
  return (
    <div>
      <Button
        variant="outline"
        className="pointer-coarse:min-h-11"
        disabled={status === "opening"}
        onClick={(event) => {
          if (!event.isTrusted) return;
          setStatus("opening");
          void invoke("open_storage_folder").then(
            () => setStatus(null),
            () => setStatus("failed"),
          );
        }}
      >
        <FolderOpen aria-hidden="true" />
        {t("open")}
      </Button>
      {status === "failed" && (
        <p role="alert" className="ui-hint mt-2">
          {t("openFailed")}
        </p>
      )}
    </div>
  );
}

function Breakdown({ usage, local }: { usage: Usage; local: boolean }) {
  const { t, i18n } = useTranslation("storage");
  const { total, allocated, partial, breakdown, rows, payloads } = usage;
  const number = new Intl.NumberFormat(i18n.language);
  const measure = (bytes: number, incomplete: boolean) =>
    !incomplete
      ? formatSize(bytes, i18n.language)
      : bytes
        ? t("atLeast", { size: formatSize(bytes, i18n.language, true) })
        : t("unknown");
  const details = (items: Usage["rows"], physical: boolean) =>
    items.map(({ key, bytes, count, partial }) => (
      <details key={key} className="group">
        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-sm py-3 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          {physical && (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${categoryColor(key)}`}
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="font-medium">{t(`labels.${key}`)}</span>
            {key !== "other" && !(partial && !count) && (
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {t(`counts.${key}`, {
                  value: partial
                    ? `≥ ${number.format(count)}`
                    : number.format(count),
                })}
              </span>
            )}
          </span>
          <span className="max-w-[45%] text-right tabular-nums">
            {measure(bytes, partial)}
          </span>
          <ChevronRight
            className="size-4 shrink-0 text-muted-foreground group-open:rotate-90"
            aria-hidden="true"
          />
        </summary>
        <p className={physical ? "ui-hint pb-4 pl-4" : "ui-hint pb-4"}>
          {t(`details.${key}`)}
        </p>
      </details>
    ));
  return (
    <div className="space-y-4">
      <section className="ui-group">
        <div className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="status">
              <h3 className="ui-hint">{t("total")}</h3>
              <p className="text-2xl font-semibold tracking-tight tabular-nums">
                {measure(total, partial)}
              </p>
              {allocated !== null && (
                <p className="ui-hint text-xs">
                  {t("allocated", { size: measure(allocated, partial) })}
                </p>
              )}
            </div>
            {local && <OpenFolder />}
          </div>
          {total > 0 && (
            <div
              aria-hidden="true"
              className="mt-4 flex h-2 gap-0.5 overflow-hidden rounded-full"
            >
              {rows.map(
                ({ key, bytes }) =>
                  bytes > 0 && (
                    <span
                      key={key}
                      className={categoryColor(key)}
                      style={{ flex: bytes }}
                    />
                  ),
              )}
            </div>
          )}
        </div>
        {partial && (
          <p role="status" className="ui-hint py-3">
            {t("partial")}
          </p>
        )}
        {!breakdown && !payloads.length && (
          <p role="status" className="ui-hint py-3">
            {t("unavailable")}
          </p>
        )}
        {!total && !partial ? (
          <p className="ui-hint py-4">{t("empty")}</p>
        ) : (
          details(rows, true)
        )}
      </section>
      {payloads.length > 0 && (
        <section className="ui-group">
          <div className="space-y-1 py-3">
            <h3 className="ui-heading">{t("contents")}</h3>
            <p className="ui-hint">{t("logical")}</p>
            {payloads.some((item) => item.partial) && (
              <p role="status" className="ui-hint">
                {t("limited")}
              </p>
            )}
          </div>
          {details(payloads, false)}
        </section>
      )}
      <p className="ui-hint">{t(breakdown ? "scope" : "group")}</p>
      {local && <p className="ui-hint">{t("folder")}</p>}
    </div>
  );
}

function Machine({
  node,
  dispatch,
  local,
  online,
  available,
  children,
}: {
  node: string;
  dispatch: Dispatch;
  local: boolean;
  online: boolean;
  available: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("storage");
  const [attempt, setAttempt] = useState(0);
  const [usage, setUsage] = useState<Usage | null>();
  useEffect(() => {
    setUsage(undefined);
    if (!online || !available) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void dispatch(node, { plugin: "storage", action: "usage" }).then(
        (result) => {
          if (live) setUsage(readUsage(result));
        },
        () => {
          if (live) setUsage(null);
        },
      );
    }, 0);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [node, dispatch, online, available, attempt]);
  return (
    <div className="space-y-4">
      <div className="flex min-w-0 items-center justify-between gap-2">
        {children}
        <Button
          variant="outline"
          className="pointer-coarse:min-h-11"
          disabled={!online || !available || usage === undefined}
          onClick={() => setAttempt((n) => n + 1)}
        >
          <RotateCw aria-hidden="true" />
          {t("refresh")}
        </Button>
      </div>
      {!online ? (
        <p className="ui-empty" role="status">
          {t("offline")}
        </p>
      ) : !available ? (
        <p className="ui-empty" role="status">
          {t("unsupported")}
        </p>
      ) : usage === undefined ? (
        <p className="ui-empty" role="status">
          {t("loading")}
        </p>
      ) : usage === null ? (
        <p className="ui-empty" role="alert">
          {t("failed")}
        </p>
      ) : (
        <Breakdown usage={usage} local={local} />
      )}
    </div>
  );
}

function Storage({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("storage");
  const computer = useComputers();
  const nodes = Object.keys(state.nodes).sort(
    (a, b) =>
      Number(b === state.local) - Number(a === state.local) ||
      Number(state.nodes[b].online) - Number(state.nodes[a].online) ||
      a.localeCompare(b),
  );
  const [selected, select] = useState(nodes[0]);
  const node = nodes.includes(selected) ? selected : nodes[0];
  if (!node)
    return (
      <p role="status" className="ui-empty">
        {t("noMachine")}
      </p>
    );
  const desktop =
    typeof window !== "undefined" &&
    isTauri() &&
    !state.phoneId &&
    !document.documentElement.hasAttribute("data-mobile-app");
  // An older peer may have a third-party plugin with the same ID.
  const catalog = state.nodes[node].snapshot?.plugins.plugins;
  const entry = isObject(catalog) ? catalog.storage : null;
  return (
    <Machine
      key={node}
      node={node}
      dispatch={dispatch}
      online={state.nodes[node].online}
      available={
        isObject(entry) && entry.digest === null && entry.status === "enabled"
      }
      local={desktop && node === state.local}
    >
      <SelectField
        aria-label={t("computer")}
        className="min-w-0 pointer-coarse:min-h-11"
        value={node}
        onValueChange={select}
        items={nodes.map((id) => {
          const { Icon, label } = computer(id);
          return {
            value: id,
            label: !state.nodes[id].online
              ? t("disconnected", { node: label })
              : desktop && id === state.local
                ? t("local", { node: label })
                : label,
            icon: <Icon aria-hidden="true" />,
          };
        })}
      />
    </Machine>
  );
}

export default {
  id: "storage",
  optional: true,
  slot: "settings-only",
  Component: () => null,
  settings: [
    {
      id: "usage",
      order: 9,
      title: { ru: ru.title, en: en.title },
      icon: <HardDrive aria-hidden="true" />,
      Component: Storage,
    },
  ],
} satisfies Plugin;
