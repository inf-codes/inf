import { Input } from "@inf.codes/ui/components/input";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@inf.codes/ui/components/tabs";
import { useI18n } from "@inf.codes/ui-runtime";
import { useId, useState } from "react";
import { presets, type Schedule } from "./model";

type Props = { value: Schedule; onChange: (value: Schedule) => void };
const units = [
  { value: "1", label: "Minutes" },
  { value: "60", label: "Hours" },
  { value: "1440", label: "Days" },
];
const labels = {
  daily: "Daily at 09:00",
  weekdays: "Weekdays at 09:00",
  weekly: "Mondays at 09:00",
  hourly: "Every hour",
};
const frequencies = [
  ...presets.map(([label, value]) => ({ value, label: labels[label] })),
  { value: "custom", label: "Custom cron" },
];

function Delay({
  minutes,
  onChange,
}: Pick<Props, "onChange"> & { minutes: number }) {
  const { t: tr } = useI18n("ui");
  const [unit, setUnit] = useState(() =>
    minutes && minutes % 1440 === 0
      ? 1440
      : minutes && minutes % 60 === 0
        ? 60
        : 1,
  );
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        type="number"
        inputMode="numeric"
        name="delay"
        aria-label={tr("Delay")}
        className="h-10 min-w-0 flex-1 sm:h-9"
        min={1}
        max={Math.floor(525600 / unit)}
        required
        value={minutes ? minutes / unit : ""}
        onChange={(event) =>
          onChange({
            kind: "delay",
            minutes: Number(event.target.value) * unit,
          })
        }
      />
      <SelectField
        className="h-10 w-1/2 sm:h-9"
        aria-label={tr("Time unit")}
        items={units}
        value={String(unit)}
        onValueChange={(value) => {
          const next = Number(value);
          onChange({ kind: "delay", minutes: (minutes / unit) * next });
          setUnit(next);
        }}
      />
    </div>
  );
}

function Cron({
  expression,
  onChange,
}: Pick<Props, "onChange"> & { expression: string }) {
  const { t: tr } = useI18n("ui");
  const hint = useId();
  const [custom, setCustom] = useState(
    !presets.some(([, value]) => expression === value),
  );
  return (
    <div className="grid min-w-0 gap-2">
      <SelectField
        className="h-10 w-full sm:h-9"
        aria-label={tr("Frequency")}
        value={custom ? "custom" : expression}
        items={frequencies}
        onValueChange={(value) => {
          setCustom(value === "custom");
          if (value !== "custom") onChange({ kind: "cron", expression: value });
        }}
      />
      {custom && (
        <>
          <Input
            aria-label={tr("Cron expression")}
            aria-describedby={hint}
            name="cron"
            autoComplete="off"
            spellCheck={false}
            required
            maxLength={128}
            className="h-10 font-mono sm:h-9"
            value={expression}
            onChange={(event) =>
              onChange({ kind: "cron", expression: event.target.value })
            }
          />
          <p id={hint} className="text-xs leading-5 text-muted-foreground">
            {tr("Minute, hour, day of month, month, day of week.")}
          </p>
        </>
      )}
    </div>
  );
}

export function Timing({ value, onChange }: Props) {
  const { t: tr } = useI18n("ui");
  const label = useId();
  return (
    <Tabs
      className="min-w-0 gap-2.5"
      value={value.kind}
      onValueChange={(kind) => {
        if (kind === value.kind) return;
        if (kind === "once") onChange({ kind, at: "" });
        if (kind === "cron") onChange({ kind, expression: presets[1][1] });
        if (kind === "delay") onChange({ kind, minutes: 60 });
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span id={label} className="font-medium">
          {tr("When")}
        </span>
        <TabsList
          aria-labelledby={label}
          className="min-w-0 grow sm:grow-0 pointer-coarse:group-data-horizontal/tabs:h-11"
        >
          <TabsTrigger value="delay">{tr("After")}</TabsTrigger>
          <TabsTrigger value="once">{tr("Date")}</TabsTrigger>
          <TabsTrigger value="cron">{tr("Repeat")}</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value={value.kind} className="min-w-0">
        {value.kind === "delay" ? (
          <Delay minutes={value.minutes} onChange={onChange} />
        ) : value.kind === "once" ? (
          <Input
            type="datetime-local"
            className="h-10 min-w-0 sm:h-9"
            required
            name="at"
            aria-label={tr("Date and time")}
            value={value.at}
            onChange={(event) =>
              onChange({ kind: "once", at: event.target.value })
            }
          />
        ) : (
          <Cron expression={value.expression} onChange={onChange} />
        )}
      </TabsContent>
    </Tabs>
  );
}
