import dots from "@iconify-icons/ph/dots-three-circle";
import { Button } from "@inf.codes/ui/components/button";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  defineView,
  errorMessage,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useCallback, useId, useRef, useState } from "react";
import { type Entry, record, type Status } from "./protocol";

const id = "inf.dots";
const area = "settings.pages/v1";
const secretsPage = "inf.operations/secrets";

function History({ items, name }: { items: Entry[]; name: string }) {
  const { t: tr, locale } = useI18n("ui");
  if (!items.length)
    return <p className="ui-empty">{tr("No recent text messages.")}</p>;
  return (
    <ol aria-label={tr("Recent messages")} className="grid min-w-0 gap-4">
      {items.map((item) => (
        <li key={item.id} className="grid min-w-0 gap-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <bdi className="text-sm font-medium wrap-anywhere">
              {item.mine ? tr("You") : name}
            </bdi>
            <time
              className="text-xs text-muted-foreground"
              dateTime={new Date(item.at).toISOString()}
            >
              {new Date(item.at).toLocaleString(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </div>
          <p dir="auto" className="whitespace-pre-wrap text-sm wrap-anywhere">
            {item.text}
          </p>
        </li>
      ))}
    </ol>
  );
}

function Settings({ url }: { url: string | null }) {
  const { t: tr } = useI18n("ui");
  const { state, query, plugin, selected, metadata } = useCore();
  const pages = useArea(area);
  const selectId = useId();
  const [data, receive] = useState<Status>();
  const [draft, choose] = useState<{ revision: number; id: string }>();
  const [history, show] = useState<{
    revision: number;
    dot: string;
    items: Entry[];
  }>();
  const [error, fail] = useState("");
  const [loadError, failed] = useState(false);
  const [busy, working] = useState("");
  const saving = useRef(false);
  const read = useCallback(
    () =>
      query<Status>("plugin.call", {
        plugin: id,
        method: "status",
        params: {},
      }),
    [query],
  );
  function update(next: Status) {
    const info = state?.plugins.find((item) => item.id === id);
    if (info && state && next.revision !== data?.revision)
      metadata.invalidate(metadata.key(state.identity, info, "catalog"));
    receive(next);
    failed(false);
  }
  const refresh = useSettingsRefresh({
    enabled: true,
    cursor: state?.cursor,
    read,
    onData: update,
    onError() {
      failed(true);
      show(undefined);
    },
  });
  const choice =
    (draft?.revision === data?.revision ? draft?.id : undefined) ??
    data?.selected;
  const dot = data?.dots.find((d) => d.id === choice && !d.paused);
  const showHistory =
    history && history.dot === choice && history.revision === data?.revision;
  async function act(
    method: "refresh" | "configure" | "history",
    model?: string,
  ) {
    if (!data || saving.current) return;
    saving.current = true;
    working(method);
    fail("");
    show(undefined);
    const params = {
      expectedRevision: data.revision,
      ...(model !== undefined && { model }),
    };
    try {
      if (method === "history" && model) {
        const items = await query<Entry[]>("plugin.call", {
          plugin: id,
          method,
          params,
        });
        show({ revision: data.revision, dot: model, items });
      } else {
        update(await plugin<Status>(id, method, params));
        choose(undefined);
      }
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      working("");
      saving.current = false;
      refresh();
    }
  }
  return (
    <div className="@container/dots grid min-w-0 gap-5">
      <section className="grid min-w-0 gap-2">
        <h3 className="ui-heading">
          {url ? tr("Gateway") : tr("Connect Dots")} {tr("on")}{" "}
          <bdi className="wrap-anywhere">{selected ?? tr("this computer")}</bdi>
        </h3>
        {url ? (
          <p className="ui-hint wrap-anywhere">{url}</p>
        ) : (
          <p className="ui-hint">
            {tr(
              "Use a personal account from a compatible Dots service. You need its service URL, account ID, user ID and access token.",
            )}
          </p>
        )}
        <p className="ui-hint">
          {tr(
            "Your messages go to a personal Dot in its existing room. A Dot can act on your requests.",
          )}
        </p>
        {loadError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            {tr("Could not read settings.")}
            <Button variant="outline" onClick={refresh}>
              {tr("Try again")}
            </Button>
          </div>
        ) : !data ? (
          <p role="status" className="ui-hint">
            {tr("Checking settings…")}
          </p>
        ) : (
          <div className="ui-group">
            {url ? (
              <div className="ui-row">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {data.token
                      ? tr("Gateway token saved")
                      : tr("Gateway token required")}
                  </p>
                  <p className="ui-hint">
                    {tr("Use set")} <code>dots</code> {tr("and key")}{" "}
                    <code>token</code>{" "}
                    {tr(
                      "in Settings → Secrets on the host computer. Use a separate gateway token, never a ChatGPT login.",
                    )}
                  </p>
                </div>
                {!selected && pages.canOpen(secretsPage) && (
                  <Button
                    className="min-h-11 sm:min-h-9"
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => pages.open(secretsPage)}
                  >
                    {tr("Open Secrets")}
                  </Button>
                )}
              </div>
            ) : (
              <details
                className="px-4 py-3 text-sm wrap-anywhere"
                open={!data.loaded}
              >
                <summary className="cursor-pointer font-medium">
                  {tr("Set up inf-dots on the computer")}
                </summary>
                <ol className="mt-3 grid list-decimal gap-3 pl-5 text-muted-foreground">
                  <li>
                    {tr("From the Inf repository, run")}
                    <code className="mt-1 block select-text rounded bg-background p-2 text-xs text-foreground">
                      mkdir -p ~/.local/bin ~/.config/inf &amp;&amp; bun build
                      --compile --no-compile-autoload-dotenv
                      --no-compile-autoload-bunfig plugins/dots/gateway/cli.ts
                      --outfile ~/.local/bin/inf-dots
                    </code>
                  </li>
                  <li>
                    {tr("Save the four values from your service in")}{" "}
                    <code>~/.config/inf/dots.json</code>{" "}
                    {tr("with permissions")} <code>0600</code>.
                    <code className="mt-1 block select-text rounded bg-background p-2 text-xs text-foreground">
                      {
                        '{"base":"https://your-service.example/","account":"…","user":"…","access":"…"}'
                      }
                    </code>
                  </li>
                  <li>
                    {tr("Restart Inf on that computer, then select")}{" "}
                    <b>{tr("Load Dots")}</b>
                    {tr(". Keep credentials on the computer.")}
                  </li>
                </ol>
              </details>
            )}
            {(!url || data.token) && (
              <div className="ui-row">
                <p className="min-w-0 flex-1 text-sm" role="status">
                  {data.loaded
                    ? data.dots.length === 0
                      ? tr("No personal Dots with rooms found.")
                      : data.dots.every((item) => item.paused)
                        ? tr("All your Dots are paused.")
                        : data.selected
                          ? tr("Connected")
                          : tr("Choose a default Dot.")
                    : tr("Load your personal Dots to connect.")}
                </p>
                <Button
                  className="min-h-11 sm:min-h-9"
                  variant={data.loaded ? "outline" : "default"}
                  disabled={!!busy}
                  onClick={() => act("refresh")}
                >
                  {busy === "refresh"
                    ? tr("Loading…")
                    : data.loaded
                      ? tr("Refresh directory")
                      : tr("Load Dots")}
                </Button>
              </div>
            )}
          </div>
        )}
      </section>
      {error && (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {!loadError && data?.loaded && (
        <section className="grid min-w-0 gap-3">
          {!!data.dots.length && (
            <>
              <Label htmlFor={selectId}>{tr("Default Dot")}</Label>
              <div className="grid min-w-0 gap-2 @min-[26rem]/dots:grid-cols-[minmax(0,1fr)_auto]">
                <SelectField
                  id={selectId}
                  className="h-11 w-full min-w-0 sm:h-9"
                  value={choice || null}
                  placeholder={tr("Choose a Dot")}
                  disabled={!!busy}
                  items={data.dots.map((d) => ({
                    value: d.id,
                    label: d.name + (d.paused ? " (paused)" : ""),
                    disabled: d.paused,
                  }))}
                  onValueChange={(value) => {
                    choose({ revision: data.revision, id: value });
                    show(undefined);
                    fail("");
                  }}
                />
                <Button
                  disabled={!dot || !!busy || choice === data.selected}
                  className="min-h-11 sm:min-h-9"
                  onClick={() => act("configure", choice)}
                >
                  {data.selected ? tr("Save default") : tr("Connect")}
                </Button>
              </div>
              <p className="ui-hint">
                {tr(
                  "You can pick a different Dot in a new chat. Each chat stays linked to its first Dot. Keep the chat private.",
                )}
              </p>
            </>
          )}
          {data.selected && dot && (
            <section className="grid min-w-0 gap-3 border-t border-border pt-4">
              <h3 className="ui-heading wrap-anywhere">
                {tr("Recent messages with")} <bdi>{dot.name}</bdi>
              </h3>
              <p className="ui-hint">
                {tr(
                  "Shows text from the last 20 room messages. Loading history sends no message.",
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  className="min-h-11 sm:min-h-9"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => act("history", choice)}
                >
                  {busy === "history"
                    ? tr("Loading…")
                    : showHistory
                      ? tr("Refresh history")
                      : tr("Load history")}
                </Button>
                {showHistory && (
                  <Button
                    variant="ghost"
                    className="min-h-11 sm:min-h-9"
                    onClick={() => show(undefined)}
                  >
                    {tr("Hide history")}
                  </Button>
                )}
              </div>
              {showHistory && <History items={history.items} name={dot.name} />}
            </section>
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <p className="ui-hint min-w-0 flex-[1_1_12rem]">
              {tr(
                "Disconnecting clears the directory. Your chats and credentials stay on the computer.",
              )}
            </p>
            <Button
              className="min-h-11 sm:min-h-9"
              variant="outline"
              disabled={!!busy}
              onClick={() => act("configure", "")}
            >
              {tr("Disconnect")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({
    area,
    id: "settings",
    render: function Page({ active }) {
      const { t: tr } = useI18n("ui");
      const { state, error } = useCore();
      if (!active) return null;
      const item = state?.plugins.find((p) => p.id === id);
      if (!state || error || !item || item.enabled === false)
        return (
          <p className="ui-empty">
            {tr("Connect to the computer and enable Dots to continue.")}
          </p>
        );
      const http = "http" in item ? item.http : null;
      const url = record(http) && record(http.dots) ? http.dots.url : null;
      const endpoint = typeof url === "string" ? url : null;
      return (
        <Settings
          url={endpoint}
          key={state.identity.nodeId + (endpoint ?? "local")}
        />
      );
    },
  });
  ui.navigation.add(area, {
    id: "settings",
    label: "Dots",
    page,
    icon: dots,
    order: 7,
  });
});
