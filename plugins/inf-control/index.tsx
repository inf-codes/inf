import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type Plugin,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { MessagesSquare } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { useId, useState } from "react";
import { useComputers } from "../devices/display";
import { GraphLauncher, GraphLink, GraphPage, GraphTitle } from "./graph";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { limits, type Owner, plugin } from "./model";
import { ControlResponse } from "./review";
import { type Channel, useChannel, useMutation, useOwner } from "./session";
import { TaskPanel } from "./tasks";

function AutoArchive({
  target,
  channel,
  deviceId,
  saving,
}: {
  target: Owner;
  channel: Channel;
  deviceId: string;
  saving: boolean;
}) {
  const { t } = useTranslation(plugin);
  const id = useId();
  const { status, submit, dismiss } = useMutation();
  if (target.autoArchive === undefined) return null;
  return (
    <div className="grid min-w-0 gap-1 py-3">
      <Label className="min-h-7 justify-between gap-4 leading-5" htmlFor={id}>
        <span id={`${id}-label`}>{t("autoArchive")}</span>
        <Switch
          id={id}
          checked={target.autoArchive}
          aria-labelledby={`${id}-label ${deviceId}`}
          aria-describedby={`${id}-hint`}
          disabled={!target.online || saving}
          aria-busy={status === "saving"}
          aria-disabled={!!status || !target.online || saving}
          onCheckedChange={(autoArchive) =>
            void submit(async () => {
              const result = await channel.invoke("configure", {
                epoch: target.epoch,
                revision: target.revision,
                autoArchive,
              });
              return (
                isObject(result) &&
                result.autoArchive === autoArchive &&
                result.limit === target.limit &&
                result.epoch === target.epoch
              );
            }, dismiss)
          }
        />
      </Label>
      <p className="ui-hint max-w-prose" id={`${id}-hint`}>
        {t("archiveHint")}
      </p>
      {(status === "unknown" || status === "failed") && (
        <div className="flex items-center justify-between gap-2">
          <p role="alert" className="ui-hint">
            {t(status)}
          </p>
          <Button size="sm" variant="outline" onClick={dismiss}>
            {t("close")}
          </Button>
        </div>
      )}
    </div>
  );
}

function Policy({
  context,
  target,
}: {
  context: PluginContext;
  target: Owner;
}) {
  const { t } = useTranslation(plugin);
  const channel = useChannel(context, target);
  const device = useComputers()(target.nodeId);
  const [next, setNext] = useState(target.limit);
  const choices = limits(target.supportsUnlimited);
  const { status, submit, dismiss } = useMutation();
  const id = useId();
  const deviceId = useId();
  return (
    <section className="ui-group" aria-labelledby={deviceId}>
      <div className="ui-row">
        <Label htmlFor={id} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <device.Icon aria-hidden="true" className="size-4 shrink-0" />
          <bdi id={deviceId} title={device.fullName}>
            {device.label}
          </bdi>
          {!target.online && (
            <span className="text-muted-foreground">{t("offline")}</span>
          )}
        </Label>
        <SelectField
          id={id}
          value={String(next)}
          disabled={!target.online || !!status}
          className="h-10 w-full sm:h-8 sm:w-48"
          items={choices.map((value) => ({
            value: String(value),
            label:
              value === "unlimited"
                ? t("unlimited")
                : value === 0
                  ? t("off")
                  : t("limit", { limit: value }),
          }))}
          onValueChange={(value) => {
            const choice = choices.find((item) => String(item) === value);
            if (choice !== undefined) setNext(choice);
          }}
        />
        {!target.supportsUnlimited && (
          <p className="ui-hint w-full">{t("updateHost")}</p>
        )}
        {next !== target.limit && (
          <div className="grid w-full min-w-0 gap-2">
            <p className="ui-hint [overflow-wrap:anywhere]">
              {t("change", { device: device.fullName })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                className="min-h-10"
                variant="outline"
                disabled={status === "saving"}
                onClick={() => {
                  dismiss();
                  setNext(target.limit);
                }}
              >
                {t("cancel")}
              </Button>
              <Button
                size="sm"
                className="min-h-10"
                disabled={!target.online || !!status}
                onClick={() =>
                  void submit(async () => {
                    const result = await channel.invoke("configure", {
                      epoch: target.epoch,
                      revision: target.revision,
                      limit: next,
                    });
                    return (
                      isObject(result) &&
                      result.limit === next &&
                      result.epoch === target.epoch + 1 &&
                      typeof result.revision === "number" &&
                      Number.isSafeInteger(result.revision) &&
                      result.revision > target.revision
                    );
                  })
                }
              >
                {t(next === 0 ? "disable" : "apply")}
              </Button>
            </div>
            {(status === "failed" || status === "unknown") && (
              <p className="ui-hint" role="alert">
                {t(status)}
              </p>
            )}
          </div>
        )}
      </div>
      <AutoArchive
        target={target}
        channel={channel}
        deviceId={deviceId}
        saving={status === "saving"}
      />
    </section>
  );
}

function Computer({
  context,
  nodeId,
}: {
  context: PluginContext;
  nodeId: string;
}) {
  const target = useOwner(context, nodeId);
  if (!target) return null;
  return <Policy key={target.key} context={context} target={target} />;
}

function Settings(context: PluginContext) {
  const { t } = useTranslation(plugin);
  const nodes = context.state.plugins.get(plugin) ?? [];
  return (
    <div className="grid min-w-0 gap-5">
      <GraphLink />
      <section>
        <h3 className="ui-heading">{t("examples")}</h3>
        <ul className="mt-2 grid list-disc gap-2 ps-5 text-sm leading-5 text-foreground marker:text-muted-foreground">
          {["rename", "team", "branch"].map((key) => (
            <li key={key}>{t(`example.${key}`)}</li>
          ))}
        </ul>
      </section>
      <fieldset className="min-w-0">
        <legend className="ui-heading">{t("policy")}</legend>
        <p className="ui-hint mt-1 mb-3">{t("hint")}</p>
        <div className="grid min-w-0 gap-3">
          {nodes.map(({ nodeId }) => (
            <Computer key={nodeId} nodeId={nodeId} context={context} />
          ))}
        </div>
        {!nodes.length && <p className="ui-empty">{t("unavailable")}</p>}
        <p className="ui-hint mt-3">{t("privacy")}</p>
      </fieldset>
    </div>
  );
}

export default {
  id: plugin,
  optional: true,
  slot: "chats.widgets",
  Component: TaskPanel,
  contributions: {
    "chat-renderer.control": ControlResponse,
    activityBar: GraphLauncher,
    "title.inf-control": GraphTitle,
    "page.inf-control": GraphPage,
  },
  settings: [
    {
      id: "tasks",
      title: { ru: ru.title, en: en.title },
      icon: <MessagesSquare aria-hidden="true" />,
      Component: Settings,
    },
  ],
} satisfies Plugin;
