import { useTranslation } from "@inf.codes/i18n";
import type { AppState, Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChartPie,
  ChevronUp,
  LoaderCircle,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useComputers } from "../devices/display";
import { ProviderIcon } from "../providers/icons";
import { type Provider, readProviders, ready } from "../providers/model";
import { useWorkbench } from "../workbench/context";
import { type Report, reportsFor } from "./reports";
import { Limits } from "./usage";

function useServer(state: AppState, target?: string) {
  const { selected, destination } = useWorkbench();
  const nodes = Object.keys(state.nodes).sort();
  const preferred =
    target ?? selected?.nodeId ?? destination?.nodeId ?? state.local;
  const node =
    preferred && nodes.includes(preferred)
      ? preferred
      : (nodes.find((n) => state.nodes[n].online) ?? nodes[0]);
  const online = state.nodes[node]?.online;
  const providers = online
    ? readProviders(state, node).filter((p) => ready(p) && p.bridge)
    : [];
  // Provider IDs contain only letters, digits and hyphens. Keep the effect
  // stable when a chat update replaces the network snapshot.
  const ids = providers.map((p) => p.id).join(",");
  const revision = state.catalog.get("provider-limits")?.revision;
  return { nodes, node, online, providers, ids, revision };
}

// The narrow layout mounts the chat list only when the drawer opens.
function Preload({ state, dispatch }: PluginContext) {
  const { node, ids, revision } = useServer(state);
  const enabled = state.catalog.get("chat-list")?.status === "enabled";
  useEffect(() => {
    if (!enabled || !node) return;
    void reportsFor(dispatch, node, ids, revision).load();
  }, [enabled, dispatch, node, ids, revision]);
  return null;
}

function ProviderRow({
  provider,
  report,
}: {
  provider: Provider;
  report?: Report;
}) {
  const { t } = useTranslation("provider-limits");
  const usage = report?.kind === "usage" ? report : undefined;
  return (
    <li className="space-y-2.5 py-3.5 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-2 font-medium">
        <ProviderIcon provider={provider} />
        {provider.name}
        {usage?.plan && (
          <span className="ml-auto text-xs text-muted-foreground">
            {usage.plan}
          </span>
        )}
      </div>
      {usage?.status === "ok" ? (
        <Limits windows={usage.windows ?? []} />
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {usage
            ? t(`state.${usage.status}`)
            : t(
                !report
                  ? "loading"
                  : report.kind === "unsupported"
                    ? "unsupported"
                    : "failed",
              )}
        </p>
      )}
    </li>
  );
}

function ServerLimits({
  batch,
  server,
  onSelect,
}: {
  batch: ReturnType<typeof reportsFor>;
  server: ReturnType<typeof useServer>;
  onSelect: (node: string) => void;
}) {
  const { t } = useTranslation("provider-limits");
  const computer = useComputers();
  const { node, nodes, providers, online } = server;
  const { reports, loading } = useSyncExternalStore(
    batch.subscribe,
    batch.snapshot,
  );
  const Icon = loading ? LoaderCircle : RotateCw;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 border-b p-2.5">
        <SelectField
          aria-label={t("computer")}
          className="h-9 min-w-0 flex-1 pointer-coarse:h-10"
          value={node}
          items={nodes.map((value) => {
            const { Icon, label } = computer(value);
            return { value, label, icon: <Icon aria-hidden="true" /> };
          })}
          onValueChange={onSelect}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9 pointer-coarse:size-10"
          aria-label={t("refresh")}
          title={t("refresh")}
          disabled={loading || !providers.length}
          onClick={() => void batch.load(true)}
        >
          <Icon
            aria-hidden="true"
            className={loading ? "motion-safe:animate-spin" : ""}
          />
        </Button>
      </div>
      {providers.length ? (
        <ul
          key={node}
          className="min-h-0 divide-y overflow-y-auto overscroll-contain px-4"
          aria-busy={loading}
        >
          {providers.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              report={reports.get(provider.id)}
            />
          ))}
        </ul>
      ) : (
        <p role="status" className="ui-empty">
          {t(online ? "empty" : "offline")}
        </p>
      )}
    </>
  );
}

function Panel({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("provider-limits");
  const [target, setTarget] = useState<string>();
  const server = useServer(state, target);
  const { node, ids, revision } = server;
  const [batch, setBatch] = useState<ReturnType<typeof reportsFor>>();
  useLayoutEffect(() => {
    if (!node) return;
    const current = reportsFor(dispatch, node, ids, revision);
    setBatch(current);
    void current.load();
  }, [dispatch, node, ids, revision]);
  if (!node) return <p className="ui-empty">{t("noNode")}</p>;
  return (
    batch && <ServerLimits batch={batch} server={server} onSelect={setTarget} />
  );
}

function ProviderLimits(props: PluginContext) {
  const { t } = useTranslation("provider-limits");
  return (
    <div className="shrink-0 border-t px-2">
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="group/limits h-11 w-full justify-start gap-2.5 px-3 text-muted-foreground md:h-(--footer-height)"
            />
          }
        >
          <ChartPie aria-hidden="true" />
          {t("short")}
          <ChevronUp
            className="ml-auto size-3.5 motion-safe:transition-transform group-data-popup-open/limits:rotate-180"
            aria-hidden="true"
          />
        </PopoverTrigger>
        <PopoverContent
          aria-label={t("title")}
          side="top"
          align="start"
          sideOffset={8}
          className="w-[min(21rem,calc(100vw-1rem),var(--available-width))] max-h-[min(76dvh,var(--available-height))] gap-0 overflow-hidden p-0"
        >
          <Panel {...props} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

export default {
  id: "provider-limits",
  slot: "chat-list.footer",
  optional: true,
  Component: ProviderLimits,
  contributions: { "chats.runtime": Preload },
} satisfies Plugin;
