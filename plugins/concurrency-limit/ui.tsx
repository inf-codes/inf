import gauge from "@iconify-icons/ph/gauge";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  defineView,
  errorMessage,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useCallback, useId, useRef, useState } from "react";
import { maxLimit, parseDraft, type Settings } from "./limits";

const backend = "inf.concurrency-limit";
const area = "settings.pages/v1";
const range = `1 to ${maxLimit.toLocaleString("en-US")}`;

type FormProps = {
  computer: string;
  settings: Settings;
  save(input: {
    limit: number | null;
    expectedRevision: number;
  }): Promise<void>;
};

export function LimitForm({ computer, settings, save }: FormProps) {
  const { t: tr } = useI18n("ui");
  const id = useId();
  const [draft, setDraft] = useState<{ value: string; revision: number }>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const current = String(settings.limit ?? "");
  const value = draft?.value ?? current;
  const limit = parseDraft(value);
  const conflict = draft && draft.revision !== settings.revision;
  const invalid = limit === undefined;

  function edit(value: string) {
    setMessage("");
    setDraft(
      value === current ? undefined : { value, revision: settings.revision },
    );
  }

  async function submit() {
    if (
      !draft ||
      conflict ||
      invalid ||
      saving.current ||
      limit === settings.limit
    )
      return;
    saving.current = true;
    setBusy(true);
    setMessage("");
    try {
      await save({ limit, expectedRevision: draft.revision });
      setDraft(undefined);
    } catch (reason) {
      setMessage(errorMessage(reason));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h3 className="ui-heading">{tr("Parallel runs")}</h3>
        <p className="ui-hint mt-1">
          {tr(
            "When the selected computer reaches its limit, new runs wait for a free slot. Active runs continue.",
          )}
        </p>
      </div>
      <div className="ui-group">
        <div className="ui-row">
          <div className="grid min-w-0 flex-1 basis-44 gap-1">
            <Label htmlFor={id} className="leading-5">
              {tr("Host limit")}
            </Label>
            <bdi className="ui-hint wrap-anywhere">{computer}</bdi>
          </div>
          <Input
            id={id}
            className="h-11 w-full tabular-nums sm:w-32 md:h-9"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="done"
            placeholder={tr("Auto")}
            value={value}
            disabled={busy || !!conflict}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : `${id}-hint`}
            onChange={(event) => edit(event.target.value)}
          />
        </div>
        <p id={`${id}-hint`} className="ui-hint py-3">
          {tr("Enter")} {range}{" "}
          {tr(
            "or leave the field blank for Auto, which allows one run per available processor.",
          )}
        </p>
      </div>
      {invalid && (
        <p id={`${id}-error`} className="text-sm text-destructive" role="alert">
          {tr("Enter a whole number from")} {range}{" "}
          {tr("or leave the field blank.")}
        </p>
      )}
      {conflict ? (
        <p role="alert" className="ui-hint">
          {tr(
            "Another device changed the limit. Reload settings to discard your draft.",
          )}
        </p>
      ) : message ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {message}
        </p>
      ) : null}
      <div className="settings-actions flex flex-wrap items-center gap-2">
        <p className="ui-hint me-auto max-md:w-full" role="status">
          {busy
            ? tr("Saving…")
            : tr("Saved limit · {value}", {
                value: settings.limit ?? tr("Auto"),
              })}
        </p>
        {draft && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => edit(current)}
          >
            {conflict ? tr("Reload settings") : tr("Cancel")}
          </Button>
        )}
        {!conflict && (
          <Button
            type="submit"
            disabled={busy || invalid || limit === settings.limit}
          >
            {tr("Save limit")}
          </Button>
        )}
      </div>
    </form>
  );
}

function Preferences() {
  const { t: tr } = useI18n("ui");
  const { state, selected, query, plugin } = useCore();
  const [settings, setSettings] = useState<Settings>();
  const [failure, setFailure] = useState("");
  const read = useCallback(
    () =>
      query<Settings>("plugin.call", {
        plugin: backend,
        method: "overview",
        params: {},
      }),
    [query],
  );
  function receive(next: Settings) {
    setFailure("");
    setSettings((current) =>
      current && current.revision > next.revision ? current : next,
    );
  }
  const refresh = useSettingsRefresh({
    enabled: true,
    cursor: state?.cursor,
    read,
    onData: receive,
    onError: (reason) => setFailure(errorMessage(reason)),
  });
  return (
    <>
      {failure && (
        <div className="ui-row">
          <p role="alert" className="ui-hint wrap-anywhere">
            {failure}
          </p>
          <Button variant="outline" type="button" onClick={refresh}>
            {tr("Try again")}
          </Button>
        </div>
      )}
      {settings ? (
        <LimitForm
          settings={settings}
          computer={selected ?? tr("This computer")}
          save={async (input) => {
            try {
              receive(await plugin<Settings>(backend, "configure", input));
            } finally {
              refresh();
            }
          }}
        />
      ) : (
        !failure && <p role="status">{tr("Loading limits…")}</p>
      )}
    </>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({
    area,
    id: "settings",
    render: function SettingsPage({ active }) {
      const { t: tr } = useI18n("ui");
      const { state, error } = useCore();
      if (!active) return null;
      if (error || !state)
        return (
          <p className="ui-empty">
            {tr("Connect to the selected computer to change its limit.")}
          </p>
        );
      if (
        !state.plugins.some(
          (item) => item.id === backend && item.enabled !== false,
        )
      )
        return (
          <p className="ui-empty">
            {tr("Enable Concurrency Limit on the selected computer.")}
          </p>
        );
      return <Preferences key={state.identity.nodeId} />;
    },
  });
  ui.navigation.add(area, {
    id: "settings",
    label: "Concurrency Limit",
    page,
    icon: gauge,
    order: 7,
  });
});
