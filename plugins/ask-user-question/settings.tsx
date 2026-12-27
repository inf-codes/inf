import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { useId, useState } from "react";
import { useComputers } from "../devices/display";

const minutes = [30, 60, 240, 480, 1440, 4320, 10080];

function MachineTimeout({
  nodeId,
  online,
  value,
  dispatch,
}: {
  nodeId: string;
  online: boolean;
  value: number;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("ask-user-question");
  const device = useComputers()(nodeId);
  const id = useId();
  const [status, setStatus] = useState<"saving" | "failed" | "unknown">();

  async function change(next: string) {
    if (!online || status === "saving" || next === String(value)) return;
    setStatus("saving");
    try {
      const result = await dispatch(nodeId, {
        plugin: "ask-user-question",
        action: "configure",
        payload: { timeoutMinutes: Number(next) },
      });
      setStatus(
        isObject(result) && result.timeoutMinutes === Number(next)
          ? undefined
          : "unknown",
      );
    } catch (error) {
      setStatus(
        error === "outcome_unknown" ||
          (error instanceof Error && error.message === "outcome_unknown")
          ? "unknown"
          : "failed",
      );
    }
  }

  return (
    <div className="ui-row">
      <Label htmlFor={id} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <device.Icon className="size-4 shrink-0" aria-hidden="true" />
        <bdi title={device.fullName}>{device.label}</bdi>
        {!online && (
          <span className="text-muted-foreground">{t("offline")}</span>
        )}
      </Label>
      <SelectField
        id={id}
        value={String(value)}
        className="h-10 w-full sm:h-8 sm:w-44"
        disabled={!online || status === "saving"}
        items={minutes.map((duration) => ({
          value: String(duration),
          label: t(`durations.${duration}`),
        }))}
        onValueChange={(next) => void change(next)}
      />
      {status && status !== "saving" && (
        <p role="alert" className="w-full text-sm text-destructive">
          {t(status)}
        </p>
      )}
    </div>
  );
}

export function QuestionSettings({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("ask-user-question");
  const nodes = state.plugins.get("ask-user-question") ?? [];
  return (
    <fieldset className="min-w-0">
      <legend className="ui-heading">{t("timeout")}</legend>
      <p className="mt-1 mb-4 text-(length:--text-ui) leading-5 text-muted-foreground">
        {t("hint")}
      </p>
      {nodes.length === 0 && (
        <p role="status" className="ui-empty">
          {t("noMachines")}
        </p>
      )}
      <div className="ui-group">
        {nodes.map(({ nodeId, online, value }) =>
          isObject(value) &&
          typeof value.timeoutMinutes === "number" &&
          minutes.includes(value.timeoutMinutes) ? (
            <MachineTimeout
              key={nodeId}
              nodeId={nodeId}
              online={online}
              value={value.timeoutMinutes}
              dispatch={dispatch}
            />
          ) : null,
        )}
      </div>
    </fieldset>
  );
}
