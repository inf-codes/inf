import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  Gauge,
  type IconComponent,
  Layers,
  LoaderCircle,
  Pencil,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import {
  type ReactNode,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
} from "react";
import { useComputers } from "../devices/display";
import { change, maximum, parseLimit, pluginId, readSettings } from "./limits";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  type Confirmation,
  compareVersion,
  type Host,
  limitsView,
} from "./model";

function HostStatus({ host }: { host: Host }) {
  const { t } = useTranslation(pluginId);
  const { effective, lastEffective, override } = host;
  const capped = override !== null && override > effective;
  const limit = capped
    ? t("capped", { value: override, limit: effective })
    : effective === 0
      ? t("paused")
      : t("effective", { limit: effective });

  if (host.online)
    return (
      <>
        {limit} · {t("usage", host)}
      </>
    );
  return (
    <>
      {lastEffective === undefined
        ? t("offline")
        : t("lastLimit", { limit: lastEffective })}
      {capped ? (
        <p>{limit}</p>
      ) : (
        lastEffective !== undefined &&
        lastEffective !== effective && (
          <p>{t("onReconnect", { limit: effective })}</p>
        )
      )}
    </>
  );
}

function LimitField({
  hostId,
  title,
  icon: Icon,
  hint,
  value,
  target,
  dispatch,
  onSaved,
}: {
  hostId?: string;
  title: string;
  icon: IconComponent;
  hint: ReactNode;
  value: number | null;
  target?: string;
  dispatch: Dispatch;
  onSaved: (result: Confirmation) => void;
}) {
  const { t } = useTranslation(pluginId);
  const id = useId();
  const label = hostId ? t("hostLabel", { node: title }) : title;
  const mode = t(hostId ? "auto" : "unlimited");
  const reset = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const focusRequested = useRef(false);
  const [draft, setDraft] = useState<string>();
  const [status, setStatus] = useState<
    "saving" | "saved" | "uncertain" | "failed" | "invalid"
  >();
  const saving = status === "saving";
  const error =
    status === "failed" || status === "uncertain" || status === "invalid";
  const custom = value !== null || draft !== undefined;
  const typed = !!draft?.trim();

  useEffect(() => {
    if (error) message.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  useEffect(() => {
    if (status !== "saved") return;
    const timer = setTimeout(() => setStatus(undefined), 1800);
    return () => clearTimeout(timer);
  }, [status]);

  function cancel() {
    setDraft(undefined);
    setStatus(undefined);
  }

  function commit() {
    if (draft === undefined) return;
    const text = draft.trim();
    if (!text) return cancel();
    const limit = parseLimit(text);
    if (limit === undefined) return setStatus("invalid");
    void save(limit);
  }

  async function save(limit: number | null) {
    if (!target || saving) return;
    if (limit === value) return cancel();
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
      if (
        reason === "outcome_unknown" ||
        (reason instanceof Error && reason.message === "outcome_unknown")
      )
        return uncertain();
      setStatus("failed");
    }
  }

  function uncertain() {
    setDraft(undefined);
    setStatus("uncertain");
  }

  return (
    <div className="grid min-w-0 items-center gap-x-4 gap-y-2 py-3 @min-[32rem]:grid-cols-[minmax(0,1fr)_13rem]">
      <div className="flex min-w-0 items-center gap-3">
        <Icon
          aria-hidden="true"
          className="size-4.5 shrink-0 text-muted-foreground"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-medium">
            <bdi className="[overflow-wrap:anywhere]">{title}</bdi>
            {saving && (
              <LoaderCircle
                aria-hidden="true"
                className="size-3.5 shrink-0 motion-safe:animate-spin"
              />
            )}
            {status === "saved" && (
              <Check aria-hidden="true" className="size-3.5 shrink-0" />
            )}
          </div>
          <div
            id={`${id}-hint`}
            className="text-(length:--text-ui) leading-5 text-muted-foreground tabular-nums"
          >
            {hint}
          </div>
        </div>
      </div>
      <fieldset
        aria-label={label}
        aria-describedby={`${id}-hint ${id}-message`}
        aria-busy={saving}
        className="ui-segments grid w-full grid-cols-2"
        disabled={!target || saving}
        onBlur={(event) => {
          if (!status && !event.currentTarget.contains(event.relatedTarget))
            commit();
        }}
      >
        <Button
          ref={reset}
          variant="ghost"
          aria-label={`${mode} · ${label}`}
          aria-pressed={!custom}
          className="h-7 rounded-md px-1 aria-pressed:border-input aria-pressed:bg-background aria-pressed:text-foreground pointer-coarse:h-10"
          onPointerDown={(event) => {
            // Reset must not first commit the number being replaced.
            if (draft !== undefined) event.preventDefault();
          }}
          onClick={() => {
            setDraft(undefined);
            void save(null);
          }}
        >
          {mode}
        </Button>
        {custom ? (
          <div className="relative min-w-0">
            <Input
              ref={(input) => {
                if (!input || !focusRequested.current) return;
                focusRequested.current = false;
                input.focus();
              }}
              aria-label={label}
              aria-describedby={`${id}-hint ${id}-message`}
              aria-invalid={status === "invalid"}
              className={`peer h-7 scroll-mb-14 rounded-md text-center font-medium text-foreground tabular-nums pointer-coarse:h-10 ${typed ? "pr-7 pl-1 pointer-coarse:pr-10" : "px-5"}`}
              inputMode="numeric"
              enterKeyHint="done"
              autoComplete="off"
              value={draft ?? String(value)}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setStatus(undefined);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit();
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  if (value === null) reset.current?.focus();
                  cancel();
                }
              }}
            />
            {typed ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`${t("save")} · ${label}`}
                className="absolute top-0 right-0 text-foreground pointer-coarse:size-10"
                onPointerDown={(event) => event.preventDefault()}
                onClick={commit}
              >
                <Check aria-hidden="true" />
              </Button>
            ) : (
              <Pencil
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-2 size-3 -translate-y-1/2 peer-focus:hidden"
              />
            )}
          </div>
        ) : (
          <Button
            variant="ghost"
            aria-label={`${t("custom")} · ${label}`}
            className="h-7 rounded-md px-1 pointer-coarse:h-10"
            onClick={() => {
              focusRequested.current = true;
              setStatus(undefined);
              setDraft("");
            }}
          >
            <Pencil aria-hidden="true" className="size-3.5" />
            {t("custom")}
          </Button>
        )}
      </fieldset>
      <div
        ref={message}
        id={`${id}-message`}
        role={error ? "alert" : "status"}
        className={
          error
            ? "col-span-full scroll-mb-3 text-(length:--text-ui) leading-5 text-destructive"
            : "sr-only"
        }
      >
        {status && t(status, { maximum })}
      </div>
    </div>
  );
}

export function LimitSettings({ state, dispatch }: PluginContext) {
  const { t } = useTranslation(pluginId);
  const computer = useComputers();
  // Different rows can save concurrently and receive their replies out of order.
  const [confirmed, setConfirmed] = useReducer(
    (previous: Confirmation | undefined, next: Confirmation) =>
      previous &&
      state.nodes[previous.id] &&
      compareVersion(previous.config, next.config) > 0
        ? previous
        : next,
    undefined,
  );
  const view = limitsView(state, confirmed);
  if (!view)
    return (
      <p role="status" className="ui-empty">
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
    <div className="@container space-y-4 md:-mt-3">
      <p className="ui-hint">{t("intro")}</p>
      {!target && (
        <p role="status" className="text-sm">
          {t("readOnly")}
        </p>
      )}
      <section className="ui-card px-4">
        <LimitField
          title={t("overall")}
          icon={Layers}
          hint={t(config.globalLimit === 0 ? "paused" : "overallHint")}
          value={config.globalLimit}
          target={target}
          dispatch={dispatch}
          onSaved={setConfirmed}
        />
        {offline && (
          <p
            role="status"
            className="pb-3 text-(length:--text-ui) [overflow-wrap:anywhere]"
          >
            {t("coordinator", { node: computer(coordinator).label })}
          </p>
        )}
      </section>
      <section>
        <h3 className="ui-heading">{t("computers")}</h3>
        <div className="ui-group mt-2">
          {hosts.map((host) => {
            const device = computer(host.id);
            return (
              <LimitField
                key={host.id}
                hostId={host.id}
                title={device.label}
                icon={device.Icon}
                hint={<HostStatus host={host} />}
                value={host.override}
                target={target}
                dispatch={dispatch}
                onSaved={setConfirmed}
              />
            );
          })}
        </div>
        <p className="mt-2 text-(length:--text-ui) leading-5 text-pretty text-muted-foreground">
          {t("automatic", { count: config.maxRunning })}
        </p>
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
