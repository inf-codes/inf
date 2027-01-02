import plugs from "@iconify-icons/ph/plugs-connected";
import { Button } from "@inf.codes/ui/components/button";
import { Check, Copy } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { Switch } from "@inf.codes/ui/components/switch";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  defineView,
  errorMessage,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useCallback, useId, useRef, useState } from "react";
import type { Settings } from "./contract";
import { absolutePath, clientConfig } from "./setup";

const backend = "inf.mcp";
const area = "settings.pages/v1";

function WriteSwitch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1 py-3">
      <Label htmlFor={id} className="min-h-7 justify-between gap-4 leading-5">
        {label}
        <Switch
          id={id}
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onCheckedChange={onChange}
        />
      </Label>
      {hint && (
        <p id={`${id}-hint`} className="ui-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

function PathField({
  label,
  hint,
  example,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  example: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t: tr } = useI18n("ui");
  const id = useId();
  const invalid = !!value && !absolutePath(value);
  return (
    <div className="grid min-w-0 items-center gap-x-4 gap-y-1.5 py-3 @min-[34rem]/mcp:grid-cols-[2fr_3fr] @min-[34rem]/mcp:gap-y-1">
      <Label htmlFor={id} className="leading-5">
        {label}
      </Label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder={example}
        dir="ltr"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        className="font-mono not-focus:text-ellipsis aria-invalid:border-danger/70 aria-invalid:ring-0 aria-invalid:focus-visible:ring-2 aria-invalid:focus-visible:ring-danger/20 @min-[34rem]/mcp:col-start-2 @min-[34rem]/mcp:row-span-2 @min-[34rem]/mcp:row-start-1"
        aria-invalid={invalid}
        aria-describedby={`${id}-hint`}
      />
      <p
        className={
          invalid
            ? "text-(length:--text-ui) leading-normal text-danger"
            : "ui-hint"
        }
        aria-live="polite"
        id={`${id}-hint`}
      >
        {invalid ? tr("Enter the full path starting with /.") : hint}
      </p>
    </div>
  );
}

function Config({ json }: { json: string }) {
  const { t: tr } = useI18n("ui");
  const output = useRef<HTMLTextAreaElement>(null);
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <div className="grid min-w-0 gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium">
          {tr("MCP client configuration")}
        </h4>
        <Button
          className="settings-action"
          aria-label={
            copy === "copied" ? tr("Copied") : tr("Copy configuration")
          }
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(json);
              setCopy("copied");
            } catch {
              setCopy("manual");
              output.current?.focus();
              output.current?.select();
            }
          }}
        >
          {copy === "copied" ? (
            <Check aria-hidden="true" />
          ) : (
            <Copy aria-hidden="true" />
          )}
          {copy === "copied" ? tr("Copied") : tr("Copy")}
        </Button>
      </div>
      {copy === "manual" && (
        <p role="status" className="ui-hint">
          {tr("Copy the selected JSON manually.")}
        </p>
      )}
      <Textarea
        ref={output}
        readOnly
        dir="ltr"
        spellCheck={false}
        aria-label={tr("MCP client configuration")}
        className="max-h-96 resize-y font-mono text-xs! leading-[18px] whitespace-break-spaces break-all pointer-coarse:resize-none"
        value={json}
        onFocus={(event) => event.currentTarget.select()}
      />
      <p className="ui-hint">
        {tr(
          "Add the Inf entry to your client’s MCP servers, restart the client and ask it to list recent Inf chats.",
        )}
      </p>
    </div>
  );
}

function Setup({ settings }: { settings: Settings }) {
  const { t: tr } = useI18n("ui");
  const [adapter, setAdapter] = useState("");
  const [profile, setProfile] = useState("");
  const [writeRevision, setWriteRevision] = useState<number>();
  const write = settings.allowWrite && writeRevision === settings.revision;
  const json = clientConfig(adapter, profile, write);
  return (
    <section className="grid min-w-0 gap-2">
      <div>
        <h3 className="ui-heading">{tr("Connect a local client")}</h3>
        <p className="ui-hint mt-1">
          {tr(
            "Enter full paths on the Mac or Linux computer running Inf Core, Bun and your client. Paths stay on this screen.",
          )}
        </p>
      </div>
      <div className="ui-group @container/mcp">
        <PathField
          label={tr("Adapter file")}
          hint={tr("Use stdio.ts from your Inf checkout.")}
          example="/…/plugins/mcp/stdio.ts"
          value={adapter}
          onChange={setAdapter}
        />
        <PathField
          label={tr("Core profile folder")}
          hint={tr("Contains the active profile’s endpoint file.")}
          example="/…/inf-profile"
          value={profile}
          onChange={setProfile}
        />
        {settings.allowWrite && (
          <WriteSwitch
            label={tr("Include --allow-write for this client")}
            checked={write}
            onChange={(value) =>
              setWriteRevision(value ? settings.revision : undefined)
            }
          />
        )}
        {json && <Config key={json} json={json} />}
      </div>
    </section>
  );
}

function Preferences() {
  const { t: tr } = useI18n("ui");
  const { query, plugin, selected, state } = useCore();
  const [data, setData] = useState<Settings>();
  const [loadError, setLoadError] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const read = useCallback(
    () =>
      query<Settings>("plugin.call", {
        plugin: backend,
        method: "status",
        params: {},
      }),
    [query],
  );
  const refresh = useSettingsRefresh({
    enabled: true,
    cursor: state?.cursor,
    read,
    onData(value) {
      setData(value);
      setLoadError("");
    },
    onError(reason) {
      setLoadError(errorMessage(reason));
    },
  });
  async function configure(allowWrite: boolean) {
    if (!data || busy) return;
    setBusy(true);
    setFailure("");
    try {
      setData(
        await plugin<Settings>(backend, "configure", {
          allowWrite,
          expectedRevision: data.revision,
        }),
      );
    } catch (reason) {
      setFailure(errorMessage(reason));
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return (
    <div className="grid min-w-0 gap-[var(--section-gap,24px)]">
      <section className="grid min-w-0 gap-2">
        <div>
          <h3 className="ui-heading wrap-anywhere">
            {tr("Profile access")} ·{" "}
            <bdi>{selected ?? tr("This computer")}</bdi>
          </h3>
          <p className="ui-hint mt-1">
            {tr(
              "Trusted MCP clients can read all chats in this profile, including archived messages. Disable MCP in Plugins to stop access.",
            )}
          </p>
        </div>
        {loadError ? (
          <div className="settings-actions flex flex-wrap items-center gap-2">
            <p role="alert" className="ui-hint wrap-anywhere">
              {loadError}
            </p>
            <Button variant="outline" onClick={refresh}>
              {tr("Try again")}
            </Button>
          </div>
        ) : data ? (
          <div className="ui-group">
            <WriteSwitch
              label={tr("Allow messages and answers")}
              hint={tr(
                "Clients with --allow-write can run agents and answer questions. Costs may apply. Review permission requests in Inf.",
              )}
              checked={data.allowWrite}
              disabled={busy}
              onChange={configure}
            />
          </div>
        ) : (
          <p role="status" className="ui-hint">
            {tr("Loading access settings…")}
          </p>
        )}
        {failure && (
          <p role="alert" className="text-sm text-danger wrap-anywhere">
            {failure}
          </p>
        )}
      </section>
      {data && !loadError && <Setup settings={data} />}
    </div>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({
    area,
    id: "settings",
    render: function MCP({ active }) {
      const { t: tr } = useI18n("ui");
      const { state, error } = useCore();
      if (!active) return null;
      if (
        error ||
        !state?.plugins.some((p) => p.id === backend && p.enabled !== false)
      )
        return (
          <p className="ui-empty">
            {tr("Connect to the computer and enable MCP to manage access.")}
          </p>
        );
      return <Preferences key={state.identity.nodeId} />;
    },
  });
  ui.navigation.add(area, {
    id: "settings",
    label: "MCP",
    icon: plugs,
    page,
    order: 7,
  });
});
