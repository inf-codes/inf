import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, isObject } from "@inf.codes/plugin-sdk";
import { Clock } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Segmented } from "@inf.codes/ui/components/segmented";
import { SelectField } from "@inf.codes/ui/components/select";
import { useEffect, useId, useMemo, useState } from "react";
import {
  dateTime,
  invoke,
  type Plan,
  presets,
  type Schedule,
  zones,
} from "./model";

type Preview = { key: string; nextAt?: number; error?: string };

// Queries may supersede each other as the user types. A late response can
// never enable confirmation of a different rule, computer or timezone.
export function usePreview(
  dispatch: Dispatch,
  nodeId: string,
  online: boolean,
  plan: Plan,
) {
  const { schedule, timezone } = plan;
  const key = JSON.stringify([nodeId, schedule, timezone]);
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => {
    if (!online) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let wake = () => {};
    function refresh() {
      if (!document.hidden) wake();
    }
    async function query() {
      try {
        const data = await invoke(dispatch, nodeId, "preview", {
          schedule,
          timezone,
        });
        if (!live) return;
        if (
          isObject(data) &&
          typeof data.nextAt === "number" &&
          typeof data.now === "number" &&
          Number.isSafeInteger(data.nextAt) &&
          Number.isSafeInteger(data.now) &&
          data.nextAt > data.now
        ) {
          // Keep the relative preview anchored to the owner's clock. This is
          // display-only, advances locally by the minute and never runs a job.
          const offset = data.now - Date.now();
          const due = data.nextAt;
          wake = () => {
            clearTimeout(timer);
            const now = Date.now() + offset;
            if (schedule.kind !== "delay" && now >= due) {
              wake = () => {};
              if (schedule.kind === "once") setPreview({ key, error: "past" });
              else {
                setPreview(undefined);
                void query();
              }
              return;
            }
            const nextAt =
              schedule.kind === "delay" ? now + schedule.minutes * 60_000 : due;
            setPreview({ key, nextAt });
            const wait =
              schedule.kind === "delay" ? 60_000 - (now % 60_000) : due - now;
            timer = setTimeout(refresh, Math.min(wait, 2_147_483_647));
          };
          wake();
        } else {
          setPreview({
            key,
            error:
              isObject(data) && typeof data.error === "string"
                ? data.error
                : "unavailable",
          });
        }
      } catch {
        if (live) setPreview({ key, error: "unavailable" });
      }
    }
    timer = setTimeout(query, 140);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [dispatch, nodeId, online, schedule, timezone, key]);
  return !online
    ? { key, error: "offline" }
    : preview?.key === key
      ? preview
      : undefined;
}

export function NextRun({
  preview,
  zone,
  id,
  showZone,
}: {
  preview?: Preview;
  zone: string;
  id?: string;
  showZone?: boolean;
}) {
  const { t, i18n } = useTranslation("automations");
  return (
    <div
      id={id}
      role="status"
      className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground"
    >
      <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      {preview?.error ? (
        <span className="text-destructive">
          {t(`error.${preview.error}`, { defaultValue: t("error.invalid") })}
        </span>
      ) : preview?.nextAt ? (
        <span>
          {t("next", { time: dateTime(preview.nextAt, zone, i18n.language) })}
          {showZone && ` · ${zone}`}
        </span>
      ) : (
        t("calculating")
      )}
    </div>
  );
}

function Delay({
  minutes,
  set,
}: {
  minutes: number;
  set(value: Schedule): void;
}) {
  const { t } = useTranslation("automations");
  const [unit, setUnit] = useState(() =>
    minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1,
  );
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        type="number"
        inputMode="numeric"
        name="delay"
        aria-label={t("interval")}
        className="h-10 min-w-0 flex-1 sm:h-9"
        min={1}
        max={Math.floor(525600 / unit)}
        required
        value={minutes ? minutes / unit : ""}
        onChange={(event) =>
          set({ kind: "delay", minutes: Number(event.target.value) * unit })
        }
      />
      <SelectField
        className="h-10 w-1/2 sm:h-9"
        aria-label={t("unit")}
        items={[1, 60, 1440].map((n) => ({
          value: String(n),
          label: t(`units.${n}`),
        }))}
        value={String(unit)}
        onValueChange={(value) => {
          const next = Number(value);
          set({ kind: "delay", minutes: (minutes / unit) * next });
          setUnit(next);
        }}
      />
    </div>
  );
}

function Cron({
  expression,
  set,
  describedBy,
  invalid,
}: {
  expression: string;
  set(value: Schedule): void;
  describedBy: string;
  invalid: boolean;
}) {
  const { t } = useTranslation("automations");
  const [custom, setCustom] = useState(
    !presets.some(([, value]) => expression === value),
  );
  const options = presets.map(([label, value]) => ({
    value: String(value),
    label: t(`presets.${label}`),
  }));
  return (
    <div className="grid min-w-0 gap-2">
      <SelectField
        className="h-10 w-full sm:h-9"
        aria-label={t("frequency")}
        value={custom ? "custom" : expression}
        items={[...options, { value: "custom", label: t("custom") }]}
        onValueChange={(value) => {
          setCustom(value === "custom");
          if (value !== "custom") set({ kind: "cron", expression: value });
        }}
      />
      {custom && (
        <>
          <Input
            aria-label={t("expression")}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            name="cron"
            autoComplete="off"
            spellCheck={false}
            required
            maxLength={128}
            className="h-10 font-mono sm:h-9"
            value={expression}
            onChange={(event) =>
              set({ kind: "cron", expression: event.target.value })
            }
          />
          <p className="text-xs leading-5 text-muted-foreground">
            {t("syntax")}
          </p>
        </>
      )}
    </div>
  );
}

export function Timing({
  plan,
  update,
  preview,
  footerHint,
}: {
  plan: Plan;
  update(values: Partial<Plan>): void;
  preview?: Preview;
  footerHint?: string;
}) {
  const { t } = useTranslation("automations");
  const { schedule, timezone } = plan;
  const label = useId();
  const zone = useId();
  const inlineHint = useId();
  const hint = footerHint ?? inlineHint;
  const choices = useMemo(() => zones(timezone), [timezone]);
  const set = (next: Schedule) => update({ schedule: next });
  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span id={label} className="font-medium">
          {t("when")}
        </span>
        <div className="min-w-0 grow sm:grow-0 [&_.ui-segment]:min-h-8 [&_.ui-segment]:px-2 [&_.ui-segment]:pointer-coarse:min-h-10">
          <Segmented
            labelledBy={label}
            value={schedule.kind}
            items={(["delay", "once", "cron"] as const).map((kind) => ({
              value: kind,
              label: t(`kind.${kind}`),
            }))}
            onValueChange={(kind) => {
              if (kind === schedule.kind) return;
              if (kind === "once") set({ kind, at: "" });
              else if (kind === "cron")
                set({ kind, expression: presets[1][1] });
              else set({ kind, minutes: 60 });
            }}
          />
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-2 sm:grid-cols-2">
        {schedule.kind === "delay" ? (
          <Delay minutes={schedule.minutes} set={set} />
        ) : schedule.kind === "once" ? (
          <Input
            type="datetime-local"
            className="h-10 min-w-0 sm:h-9"
            required
            name="at"
            aria-label={t("date")}
            aria-describedby={hint}
            aria-invalid={!!schedule.at && !!preview?.error}
            value={schedule.at}
            onChange={(event) => set({ kind: "once", at: event.target.value })}
          />
        ) : (
          <Cron
            expression={schedule.expression}
            set={set}
            describedBy={hint}
            invalid={preview?.error === "cron"}
          />
        )}
        <div className="min-w-0">
          <label htmlFor={zone} className="sr-only">
            {t("timezone")}
          </label>
          <NativeSelect
            id={zone}
            name="timezone"
            className="w-full min-w-0 [&_select]:h-10 [&_select]:text-base sm:[&_select]:h-9 sm:[&_select]:text-sm"
            value={timezone}
            onChange={(event) => update({ timezone: event.target.value })}
          >
            {choices.map((item) => (
              <NativeSelectOption value={item} key={item}>
                {item}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      {!footerHint && <NextRun id={hint} preview={preview} zone={timezone} />}
    </div>
  );
}
