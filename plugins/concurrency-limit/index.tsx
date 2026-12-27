import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { Check, Gauge, LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useComputers } from "../devices/display";
import {
  change,
  maximum,
  parseLimit,
  pluginId,
  readSettings,
  type Settings,
} from "./limits";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { limitsView } from "./model";

function LimitField({
  hostId,
  title,
  hint,
  value,
  placeholder,
  target,
  dispatch,
  onSaved,
}: {
  hostId?: string;
  title: string;
  hint: ReactNode;
  value: number | null;
  placeholder: string;
  target?: string;
  dispatch: Dispatch;
  onSaved: (result: { id: string; config: Settings }) => void;
}) {
  const { t } = useTranslation(pluginId);
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const [status, setStatus] = useState<
    "saving" | "saved" | "uncertain" | "failed" | "invalid"
  >();
  const saving = status === "saving";
  const error =
    status === "failed" || status === "uncertain" || status === "invalid";

  useEffect(() => {
    if (status !== "saved") return;
    const timer = setTimeout(() => setStatus(undefined), 1800);
    return () => clearTimeout(timer);
  }, [status]);

  async function commit() {
    if (!target || saving || draft === undefined || status === "uncertain")
      return;
    const text = draft.trim();
    const limit = text ? parseLimit(text) : null;
    if (limit === undefined) {
      setStatus("invalid");
      return;
    }
    if (limit === value) {
      setDraft(undefined);
      setStatus(undefined);
      return;
    }
    setStatus("saving");
    try {
      const reply = await dispatch(target, {
        plugin: pluginId,
        action: "update",
        payload: change(hostId, limit),
      });
      const config = readSettings(reply);
      if (
        !config ||
        (hostId
          ? (config.overrides.get(hostId) ?? null)
          : config.globalLimit) !== limit
      )
        return uncertain();
      onSaved({ id: target, config });
      setDraft(undefined);
      setStatus("saved");
    } catch (reason) {
      if (reason === "outcome_unknown") return uncertain();
      setStatus("failed");
    }
  }

  function uncertain() {
    setDraft(undefined);
    setStatus("uncertain");
  }

  return (
    <div className="space-y-1 py-3 md:py-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <Label
          htmlFor={id}
          className="min-w-0 leading-5 [overflow-wrap:anywhere]"
        >
          {title}
          {saving && (
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin"
            />
          )}
          {status === "saved" && (
            <Check aria-hidden="true" className="size-3.5 shrink-0" />
          )}
        </Label>
        <div
          id={`${id}-hint`}
          className="col-span-2 text-[13px] leading-5 text-muted-foreground sm:col-span-1 sm:col-start-1 sm:row-start-2"
        >
          {hint}
        </div>
        <Input
          id={id}
          aria-label={hostId ? t("hostLabel", { node: title }) : title}
          aria-describedby={`${id}-hint ${id}-message`}
          aria-invalid={status === "invalid"}
          aria-busy={saving}
          className="col-start-2 row-start-1 h-10 w-28 text-right tabular-nums sm:row-span-2 md:h-9 md:w-32"
          inputMode="numeric"
          autoComplete="off"
          disabled={!target || saving}
          value={draft ?? String(value ?? "")}
          placeholder={placeholder}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setStatus(undefined);
          }}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              event.stopPropagation();
              setDraft(undefined);
              setStatus(undefined);
            }
          }}
        />
      </div>
      <div
        id={`${id}-message`}
        role={error ? "alert" : "status"}
        className={error ? "text-xs leading-5 text-destructive" : "sr-only"}
      >
        {status && t(status, { maximum })}
      </div>
    </div>
  );
}

export function LimitSettings({ state, dispatch }: PluginContext) {
  const { t } = useTranslation(pluginId);
  const computer = useComputers();
  const [confirmed, setConfirmed] = useState<{
    id: string;
    config: Settings;
  }>();
  const view = limitsView(state, confirmed);
  if (!view)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("unavailable")}
      </p>
    );
  const { target, hosts, coordinator, config } = view;
  const offline =
    config.globalLimit !== null &&
    config.globalLimit > 0 &&
    hosts.length > 1 &&
    !state.nodes[coordinator].online;
  return (
    <div className="space-y-4 md:space-y-6">
      <p className="text-sm leading-5 text-muted-foreground">{t("intro")}</p>
      {!target && (
        <p role="status" className="text-sm">
          {t("readOnly")}
        </p>
      )}
      <section className="border-y">
        <LimitField
          title={t("overall")}
          hint={t("overallHint")}
          value={config.globalLimit}
          placeholder={t("unlimited")}
          target={target}
          dispatch={dispatch}
          onSaved={setConfirmed}
        />
        {offline && (
          <p
            role="status"
            className="pb-4 text-[13px] [overflow-wrap:anywhere]"
          >
            {t("coordinator", { node: computer(coordinator).label })}
          </p>
        )}
      </section>
      <section>
        <h3 className="text-sm font-medium">{t("computers")}</h3>
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          {t("automatic", { max: config.maxRunning })}
        </p>
        <div className="mt-3 divide-y border-y">
          {hosts.map((host) => (
            <LimitField
              key={host.id}
              hostId={host.id}
              title={computer(host.id).label}
              hint={
                <>
                  <p>
                    {host.capacity
                      ? t("processors", { total: host.capacity })
                      : t("unknown")}{" "}
                    · {t("effective", { limit: host.effective })}
                  </p>
                  <p>{host.online ? t("usage", host) : t("offline")}</p>
                </>
              }
              value={host.override}
              placeholder={t("auto")}
              target={target}
              dispatch={dispatch}
              onSaved={setConfirmed}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

export default {
  id: pluginId,
  optional: true,
  slot: "settings-only",
  Component: () => null,
  settings: [
    {
      id: "configuration",
      title: { ru: ru.title, en: en.title },
      icon: <Gauge aria-hidden="true" />,
      Component: LimitSettings,
    },
  ],
} satisfies Plugin;
