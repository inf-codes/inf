import { useTranslation } from "@inf.codes/i18n";
import type { AppState, Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { LoaderCircle, RotateCw } from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useComputers } from "../devices/display";
import { groupScopes } from "../groups";
import { ProviderIcon } from "../providers/icons";
import { type Provider, readProviders, ready } from "../providers/model";
import { useChatNavigation } from "../workbench/context";
import { type Report, reconcileReports, reportsFor } from "./reports";
import { Limits } from "./usage";

function useServer(state: AppState, target?: string) {
  const { selected, destination } = useChatNavigation();
  const nodes = Object.keys(state.nodes).sort();
  const preferred =
    target ?? selected?.nodeId ?? destination?.nodeId ?? state.local;
  const node =
    preferred && nodes.includes(preferred)
      ? preferred
      : (nodes.find((n) => state.nodes[n].online) ?? nodes[0]);
  const online = state.nodes[node]?.online;
  const groupOf = useMemo(() => groupScopes(state), [state]);
  const providers = online
    ? readProviders(state, node).filter((p) => ready(p) && p.bridge)
    : [];
  // Provider IDs contain only letters, digits and hyphens. Keep the effect
  // stable when a chat update replaces the network snapshot.
  const ids = providers.map((p) => p.id).join(",");
  const revision = state.catalog.get("provider-limits")?.revision;
  return {
    nodes,
    node,
    online,
    providers,
    ids,
    revision,
    group: groupOf(node),
    groupOf,
  };
}

// The narrow layout mounts the chat list only when the drawer opens.
function Preload({ state, dispatch }: PluginContext) {
  const { node, ids, revision, group, groupOf } = useServer(state);
  useLayoutEffect(() => {
    reconcileReports(dispatch, (id) =>
      state.nodes[id]?.online ? groupOf(id) : undefined,
    );
  }, [dispatch, state, groupOf]);
  const enabled = state.catalog.get("chat-list")?.status === "enabled";
  useEffect(() => {
    if (!enabled || !node) return;
    void reportsFor(dispatch, node, ids, revision, group).load();
  }, [enabled, dispatch, node, ids, revision, group]);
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
  const { node, ids, revision, group } = server;
  const [batch, setBatch] = useState<ReturnType<typeof reportsFor>>();
  useLayoutEffect(() => {
    if (!node) return;
    const current = reportsFor(dispatch, node, ids, revision, group);
    setBatch(current);
    void current.load();
  }, [dispatch, node, ids, revision, group]);
  if (!node) return <p className="ui-empty">{t("noNode")}</p>;
  return (
    batch && <ServerLimits batch={batch} server={server} onSelect={setTarget} />
  );
}

export default {
  id: "provider-limits",
  slot: "chat-list.footer",
  optional: true,
  Component: Panel,
  contributions: { "chats.runtime": Preload },
} satisfies Plugin;
