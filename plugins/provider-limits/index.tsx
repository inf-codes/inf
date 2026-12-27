import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { SelectField } from "@inf.codes/ui/components/select";
import { ChartPie, ChevronRight, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useComputers } from "../devices/display";
import { readReport } from "../providers/diagnostics";
import { ProviderIcon } from "../providers/icons";
import { readProviders, readTurn, ready } from "../providers/model";
import { useDefault } from "../providers/preferences";
import { useWorkbench } from "../workbench/context";
import { Limits } from "./usage";

function Report({
  dispatch,
  node,
  id,
}: {
  dispatch: Dispatch;
  node: string;
  id: string;
}) {
  const { t } = useTranslation("provider-limits");
  const [report, setReport] = useState<ReturnType<typeof readReport>>();
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const value = await dispatch(node, {
          plugin: "providers",
          action: "usage",
          payload: { id },
        });
        if (current) setReport(readReport("usage", value));
      } catch {
        if (current) setReport({ kind: "failed" });
      } finally {
        if (current) setLoading(false);
      }
    }
    queueMicrotask(() => {
      if (current) void load();
    });
    return () => {
      current = false;
    };
  }, [node, id, revision, dispatch]);

  const usage = report?.kind === "usage" ? report : undefined;
  const Icon = loading ? LoaderCircle : RotateCw;
  return (
    <div
      className="ui-card space-y-3 px-4 pt-2 pb-4 [overflow-wrap:anywhere]"
      aria-busy={loading}
    >
      <div className="flex items-center justify-between gap-2">
        <p
          role={report?.kind === "failed" ? "alert" : "status"}
          className="font-medium"
        >
          {usage
            ? t(`state.${usage.status}`)
            : t(
                !report
                  ? "loading"
                  : report.kind === "unsupported"
                    ? "unsupported"
                    : "failed",
              )}
          {usage?.plan && (
            <span className="text-muted-foreground"> · {usage.plan}</span>
          )}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-mr-2 pointer-coarse:size-10"
          aria-label={t("refresh")}
          title={t("refresh")}
          disabled={loading}
          onClick={() => {
            setLoading(true);
            refresh((value) => value + 1);
          }}
        >
          <Icon
            aria-hidden="true"
            className={loading ? "motion-safe:animate-spin" : ""}
          />
        </Button>
      </div>
      {usage?.status === "ok" && <Limits windows={usage.windows ?? []} />}
    </div>
  );
}

function Panel({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("provider-limits");
  const computer = useComputers();
  const { selected, destination } = useWorkbench();
  const [target, setTarget] = useState(
    selected?.nodeId ?? destination?.nodeId ?? state.local,
  );
  const [choice, setChoice] = useState<string>();
  const nodes = Object.keys(state.nodes).sort();
  const node =
    target && nodes.includes(target)
      ? target
      : (nodes.find((n) => state.nodes[n].online) ?? nodes[0]);
  const preferred = useDefault(node ?? "");
  if (!node) return <p className="ui-empty">{t("noNode")}</p>;
  const online = state.nodes[node].online;
  const providers = readProviders(state, node).filter(
    (p) => ready(p) && p.bridge,
  );
  const turn =
    selected?.nodeId === node ? readTurn(state, node, selected.id) : undefined;
  const current = choice ?? turn?.choice.provider ?? preferred?.provider;
  const active = providers.find((p) => p.id === current) ?? providers[0];
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-2 @xs:grid-cols-2">
        <SelectField
          aria-label={t("computer")}
          className="h-10 w-full min-w-0"
          value={node}
          items={nodes.map((value) => {
            const { Icon, label } = computer(value);
            return { value, label, icon: <Icon aria-hidden="true" /> };
          })}
          onValueChange={(value) => {
            setTarget(value);
            setChoice(undefined);
          }}
        />
        {online && active && (
          <SelectField
            aria-label={t("agent")}
            className="h-10 w-full min-w-0"
            value={active.id}
            items={providers.map((provider) => ({
              value: provider.id,
              label: provider.name,
              icon: <ProviderIcon provider={provider} />,
            }))}
            onValueChange={setChoice}
          />
        )}
      </div>
      {!online || !active ? (
        <p role="status" className="ui-empty">
          {t(online ? "empty" : "offline")}
        </p>
      ) : (
        <Report
          key={JSON.stringify([node, active.id])}
          dispatch={dispatch}
          node={node}
          id={active.id}
        />
      )}
    </>
  );
}

function ProviderLimits(props: PluginContext) {
  const { t } = useTranslation("provider-limits");
  return (
    <div className="shrink-0 border-t px-2 py-1.5">
      <Dialog>
        <DialogTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="group/limits h-11 w-full justify-start gap-2.5 px-3 text-muted-foreground md:pointer-fine:h-9"
            />
          }
        >
          <ChartPie aria-hidden="true" />
          {t("short")}
          <ChevronRight
            className="ml-auto size-3.5 motion-safe:transition-transform motion-safe:group-hover/limits:translate-x-0.5"
            aria-hidden="true"
          />
        </DialogTrigger>
        <DialogContent
          forceBackdrop
          closeLabel={t("close")}
          className="@container grid-cols-1 gap-4 sm:max-w-md"
        >
          <DialogHeader className="pr-6">
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <Panel {...props} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default {
  id: "provider-limits",
  slot: "chat-list.footer",
  optional: true,
  Component: ProviderLimits,
} satisfies Plugin;
