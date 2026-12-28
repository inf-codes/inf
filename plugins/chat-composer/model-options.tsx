import { useTranslation } from "@inf.codes/i18n";
import type { AgentInfo, Choice, Model } from "@inf.codes/plugin-sdk/chat";
import { ShieldAlert } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { StepSlider } from "@inf.codes/ui/components/slider";
import { useId } from "react";
import { modelNamespace } from "./model-i18n";
import { reasoningName } from "./models";

export function AccessNotice() {
  const { t } = useTranslation(modelNamespace);
  return (
    <div
      role="note"
      className="flex items-start gap-2 rounded-lg bg-foreground/5 p-2.5 text-xs leading-4"
    >
      <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="font-medium">{t("accessTitle")}</p>
        <p className="mt-1 text-muted-foreground">{t("access")}</p>
      </div>
    </div>
  );
}

function Option({
  label,
  options,
  value,
  change,
  fallback,
}: {
  label: string;
  options: (string | { value: string; name: string })[];
  value?: string;
  change: (value: string) => void;
  fallback?: string;
}) {
  const { t } = useTranslation(modelNamespace);
  const field = useId();
  if (!options.length) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-(length:--text-ui)">
      <Label
        className="min-w-0 text-(length:--text-ui) font-normal [overflow-wrap:anywhere]"
        htmlFor={field}
      >
        {label}
      </Label>
      <SelectField
        id={field}
        size="sm"
        className="max-w-[57%]"
        value={value ?? ""}
        onValueChange={change}
        items={[
          { value: "", label: fallback ?? t("automatic") },
          ...options.map((option) =>
            typeof option === "string"
              ? { value: option, label: option }
              : { value: option.value, label: option.name },
          ),
        ]}
      />
    </div>
  );
}

interface OptionProps {
  choice: Choice;
  model?: Model;
  onChange: (next: Choice) => void;
}

export function ExtraOptions({
  agent,
  choice,
  model,
  onChange,
}: OptionProps & { agent: AgentInfo }) {
  const { t } = useTranslation(modelNamespace);
  const fields = agent.sessionOptions ? (model?.sessionOptions ?? []) : [];
  const sessionOptions = choice.sessionOptions ?? {};
  function updateSession(id: string, value: boolean | string | undefined) {
    const next = { ...sessionOptions };
    if (value === undefined) delete next[id];
    else next[id] = value;
    onChange({ ...choice, sessionOptions: next });
  }
  return (
    <>
      {agent.plan && (
        <Option
          label={t("promptMode")}
          fallback={t("standard")}
          options={[{ value: "plan", name: t("plan") }]}
          value={choice.promptMode}
          change={(value) =>
            onChange({
              ...choice,
              promptMode: value === "plan" ? "plan" : undefined,
            })
          }
        />
      )}
      {fields.map((field) => {
        const boolean = typeof field.currentValue === "boolean";
        const options = boolean
          ? [
              { value: "true", name: t("on") },
              { value: "false", name: t("off") },
            ]
          : (field.options ?? []);
        const initial =
          options.find((item) => item.value === String(field.currentValue))
            ?.name ?? String(field.currentValue);
        const saved = sessionOptions[field.id];
        return (
          <Option
            key={field.id}
            label={field.name}
            options={options}
            fallback={t("automaticValue", { value: initial })}
            value={saved === undefined ? "" : String(saved)}
            change={(value) =>
              updateSession(
                field.id,
                !value ? undefined : boolean ? value === "true" : value,
              )
            }
          />
        );
      })}

      {(choice.serviceTier === "fast" ||
        choice.serviceTier === "ultrafast" ||
        sessionOptions.fast === true) && (
        <p className="text-xs text-muted-foreground">{t("premium")}</p>
      )}
    </>
  );
}

export function ModelControls({ model, choice, onChange }: OptionProps) {
  const { t } = useTranslation(modelNamespace);
  const levels = model?.efforts ?? [];
  const speeds = model?.serviceTiers ?? [];
  const canAdjustSpeed = speeds.some((value) => value !== "default");
  if (!levels.length && !canAdjustSpeed) return null;
  const effort =
    choice.effort && levels.includes(choice.effort)
      ? levels.indexOf(choice.effort) + 1
      : 0;
  const steps = [t("automatic"), ...levels.map(reasoningName)];
  const speed = choice.serviceTier ?? "";
  return (
    <div className="flex shrink-0 items-center gap-3 border-t px-2.5 py-0.5 select-none">
      {levels.length > 0 && (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span
            className="w-[4.25rem] max-w-[42%] truncate text-(length:--text-ui) font-medium"
            title={steps[effort]}
          >
            {steps[effort]}
          </span>
          <StepSlider
            className="flex-1"
            aria-label={t("effort")}
            steps={steps}
            value={effort}
            onValueChange={(index) =>
              onChange({ ...choice, effort: levels[index - 1] })
            }
          />
        </div>
      )}
      {canAdjustSpeed && (
        <SelectField
          size="sm"
          aria-label={t("serviceTier")}
          title={t("serviceTier")}
          value={speed === "default" ? "" : speed}
          className="ml-auto w-[6.75rem] max-w-[44%] shrink-0 text-(length:--text-ui) font-medium"
          onValueChange={(next) =>
            onChange({ ...choice, serviceTier: next || undefined })
          }
          items={[
            {
              value: "",
              label: speeds.includes("default")
                ? t("tierDefault")
                : t("automatic"),
            },
            ...speeds
              .filter((value) => value !== "default")
              .map((value) => ({ value, label: reasoningName(value) })),
          ]}
        />
      )}
    </div>
  );
}
