import plugs from "@iconify-icons/ph/plugs-connected";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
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

function Config({ json }: { json: string }) {
  const { t: tr } = useI18n("ui");
  const output = useRef<HTMLTextAreaElement>(null);
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <div className="grid min-w-0 gap-2">
      <Textarea
        ref={output}
        readOnly
        spellCheck={false}
        aria-label={tr("MCP client configuration")}
        className="max-h-72 resize-y font-mono text-xs leading-5 wrap-anywhere"
        value={json}
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="min-h-10 sm:min-h-9"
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
          {copy === "copied" ? tr("Copied") : tr("Copy configuration")}
        </Button>
        {copy === "manual" && (
          <span role="status" className="ui-hint">
            {tr("Copy the selected JSON manually.")}
          </span>
        )}
      </div>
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
  const id = useId();
  const [adapter, setAdapter] = useState("");
  const [profile, setProfile] = useState("");
  const [writeRevision, setWriteRevision] = useState<number>();
  const write = settings.allowWrite && writeRevision === settings.revision;
  const json = clientConfig(adapter, profile, write);
  return (
    <section className="grid min-w-0 gap-3">
      <div>
        <h3 className="ui-heading">{tr("Connect a local client")}</h3>
        <p className="ui-hint mt-1">
          {tr(
            "Run the client and Bun on the same Mac or Linux computer as Inf Core. Enter full paths on that computer. These paths stay on this screen.",
          )}
        </p>
      </div>
      {[
        {
          label: "Adapter file",
          hint: "Use plugins/mcp/stdio.ts from your Inf checkout.",
          value: adapter,
          set: setAdapter,
        },
        {
          label: "Core profile folder",
          hint: "Choose the running profile that contains the endpoint file.",
          value: profile,
          set: setProfile,
        },
      ].map(({ label, hint, value, set }, index) => {
        const field = id + index;
        const invalid = !!value && !absolutePath(value);
        return (
          <div className="grid min-w-0 gap-1.5" key={label}>
            <Label htmlFor={field}>{label}</Label>
            <Input
              id={field}
              value={value}
              onChange={(e) => set(e.currentTarget.value)}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              className="min-h-10 sm:min-h-9"
              aria-invalid={invalid}
              aria-describedby={`${field}-hint`}
            />
            <p className="ui-hint" id={`${field}-hint`}>
              {invalid ? tr("Enter the full path starting with /.") : hint}
            </p>
          </div>
        );
      })}
      {settings.allowWrite && (
        <Label className="min-h-10 gap-3 leading-5" htmlFor={id}>
          <Checkbox
            id={id}
            checked={write}
            onCheckedChange={(value) =>
              setWriteRevision(value ? settings.revision : undefined)
            }
          />
          {tr("Include --allow-write for this client")}
        </Label>
      )}
      {json && <Config key={json} json={json} />}
    </section>
  );
}

function Preferences() {
  const { t: tr } = useI18n("ui");
  const { query, plugin, selected, state } = useCore();
  const id = useId();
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
    <div className="grid min-w-0 gap-6">
      <section>
        <h3 className="ui-heading wrap-anywhere">
          {selected ?? tr("This computer")}
        </h3>
        <p className="ui-hint mt-1 mb-3">
          {tr(
            "Trusted MCP clients can read all chats in this profile, including archived messages. Disable MCP in Plugins to stop access.",
          )}
        </p>
        {loadError ? (
          <div className="grid justify-items-start gap-2">
            <p role="alert" className="ui-hint wrap-anywhere">
              {loadError}
            </p>
            <Button variant="outline" onClick={refresh}>
              {tr("Try again")}
            </Button>
          </div>
        ) : data ? (
          <div className="ui-group">
            <div className="grid min-w-0 gap-1 py-3">
              <Label
                htmlFor={id}
                className="min-h-8 justify-between gap-5 leading-5"
              >
                {tr("Allow messages and answers")}
                <Switch
                  id={id}
                  checked={data.allowWrite}
                  disabled={busy}
                  aria-describedby={`${id}-hint`}
                  onCheckedChange={configure}
                />
              </Label>
              <p id={`${id}-hint`} className="ui-hint">
                {tr(
                  "Clients launched with --allow-write can start agent turns and answer questions. This may cost money. Review permission requests in Inf.",
                )}
              </p>
            </div>
          </div>
        ) : (
          <p role="status" className="ui-hint">
            {tr("Loading access settings…")}
          </p>
        )}
        {failure && (
          <p
            role="alert"
            className="mt-2 text-sm text-destructive wrap-anywhere"
          >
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
