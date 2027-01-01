import dots from "@iconify-icons/ph/dots-three-circle";
import { Button } from "@inf.codes/ui/components/button";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { defineView, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useCallback, useId, useRef, useState } from "react";
import { type Attempt, GatewayToken, SignInPanel } from "./credentials";
import { type Entry, record, type Status } from "./protocol";

const id = "inf.dots";
const area = "settings.pages/v1";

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
  const { state, query, plugin, selected, metadata, local } = useCore();
  const panel = useRef<HTMLDivElement>(null);
  const [editing, edit] = useState<number>();
  const [attempt, signIn] = useState<Attempt>();
  const [retry, offerRetry] = useState(false);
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
    if (next.loaded) edit(undefined);
    receive(next);
    failed(false);
  }
  const refresh = useSettingsRefresh({
    enabled: !attempt,
    cursor: state?.cursor,
    read,
    onData(next) {
      if (!saving.current) update(next);
    },
    onError() {
      if (saving.current) return;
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
  const firstConnection = !data?.loaded || !data.dots.some((d) => !d.paused);
  const credentialsRequired = data && !data.token && !!url;
  const localAccount = !url && selected === null;
  const entering =
    data &&
    !data.loaded &&
    (credentialsRequired || editing === data.secretRevision);

  function begin(current: Status, action: Attempt["action"]) {
    if (!localAccount || current.loaded) return;
    fail("");
    offerRetry(false);
    signIn({action, expectedRevision:current.revision, secretRevision:current.secretRevision});
  }

  function finish(result: { connected: Status } | { error: unknown }) {
    signIn(undefined);
    if ("connected" in result) {
      update(result.connected);
      choose(undefined);
    } else {
      const code = record(result.error) ? result.error.code : undefined;
      offerRetry(code !== "revision_conflict" && code !== "companion_missing");
      fail(code === "dots_denied" ? tr("Use a personal ChatGPT account with access to Dots.")
        : code === "dots_transport" ? tr("Could not load your Dots. Check your connection and try again.")
        : code === "revision_conflict" ? tr("Settings changed on another device. Check them and try again.")
        : code === "companion_missing" ? tr("Update Inf on the selected computer and try again.")
        : tr("ChatGPT sign-in failed or expired. Try again or use a device code."));
    }
    refresh();
  }

  async function act(
    method: "refresh" | "configure" | "history",
    model?: string,
    credentials?: string,
  ) {
    if (
      !data ||
      saving.current ||
      attempt ||
      (credentials !== undefined && (selected !== null || !url))
    )
      return;
    saving.current = true;
    working(method);
    fail("");
    offerRetry(false);
    show(undefined);
    let writing = credentials !== undefined;
    try {
      // The host may have saved credentials while a paired device was waiting.
      const current = entering && selected !== null ? await read() : data;
      if (!panel.current?.isConnected) return;
      if (current !== data && current.loaded) {
        update(current);
        return;
      }
      const params = {
        expectedRevision: current.revision,
        ...(model !== undefined && { model }),
      };
      let secretRevision = current.secretRevision;
      if (credentials !== undefined) {
        const saved = await local<{ revision: number }>("secrets.set", {
          set: "dots",
          key: "token",
          expectedRevision: secretRevision,
          value: credentials,
        });
        if (!panel.current?.isConnected) return;
        writing = false;
        secretRevision = saved.revision;
      }
      if (method === "history" && model) {
        const items = await query<Entry[]>("plugin.call", {
          plugin: id,
          method,
          params,
        });
        show({ revision: data.revision, dot: model, items });
      } else {
        const next = await plugin<Status>(
          id,
          method,
          method === "refresh"
            ? { ...params, secretRevision, connect: firstConnection }
            : params,
        );
        if (!panel.current?.isConnected) return;
        update(next);
        if (next.needsAccount && localAccount) begin(next, "browser");
        else edit(next.needsAccount ? next.secretRevision : undefined);
        choose(undefined);
      }
    } catch (e) {
      const code = record(e) ? e.code : undefined;
      if (code === "revision_conflict") {
        fail(
          tr("Settings changed on another device. Check them and try again."),
        );
      } else if (writing) {
        fail(tr("Could not save credentials on this computer. Try again."));
      } else if (code === "dots_build") {
        fail(tr("Update Inf on the selected computer and try again."));
      } else if (code === "dots_access" || code === "dots_token") {
        if (localAccount) {
          offerRetry(true);
          fail(tr("Sign in again with a personal ChatGPT account that has access to Dots."));
        } else {
          fail(url ? tr("Check your account details and reconnect.") : tr("Sign in to ChatGPT in Settings → Dots on the host computer."));
          if (!credentials) edit(data.secretRevision);
        }
      } else {
        fail(
          tr(
            "Could not reach Dots. Check the service and your connection, then try again.",
          ),
        );
      }
    } finally {
      working("");
      saving.current = false;
      refresh();
    }
  }
  return (
    <div ref={panel} className="@container/dots grid min-w-0 gap-5">
      <section className="grid min-w-0 gap-2">
        <h3 className="ui-heading wrap-anywhere">
          {url ? tr("Gateway") : tr("Personal account")}
          {selected !== null && (
            <>
              {" "}
              · <bdi>{selected}</bdi>
            </>
          )}
        </h3>
        {url && <p className="ui-hint wrap-anywhere">{url}</p>}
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
          <div className="ui-group" aria-busy={!!busy}>
            {attempt && localAccount ? (
              <SignInPanel key={attempt.action} attempt={attempt} finish={finish}
                cancel={() => signIn(undefined)} useDevice={() => begin(data, "device")} />
            ) : entering && selected === null && url ? (
              <GatewayToken
                key={data.secretRevision}
                busy={!!busy}
                connect={(value) => act("refresh", undefined, value)}
                cancel={
                  credentialsRequired
                    ? undefined
                    : () => {
                        edit(undefined);
                        fail("");
                      }
                }
              />
            ) : entering ? (
              <div className="ui-row">
                <p className="min-w-0 flex-[1_1_12rem] text-sm" role="status">
                  {url ? tr("Enter the gateway token in Settings → Dots on the host computer.")
                       : tr("Sign in to ChatGPT in Settings → Dots on the host computer.")}
                </p>
                <Button
                  className="min-h-11 sm:min-h-9"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => act("refresh")}
                >
                  {busy ? tr("Connecting…") : tr("Connect Dots")}
                </Button>
              </div>
            ) : (
              <div className="ui-row">
                <div className="grid min-w-0 flex-[1_1_12rem] gap-1">
                  <p className="text-sm font-medium" role="status">
                    {data.loaded
                      ? data.dots.length === 0
                        ? tr("No personal Dots with rooms found.")
                        : data.dots.every((item) => item.paused)
                          ? tr("All your Dots are paused.")
                          : data.selected
                            ? tr("Connected")
                            : tr("Choose a default Dot.")
                      : tr("Inf will select your first active Dot.")}
                  </p>
                  <p className="ui-hint">
                    {data.loaded
                      ? firstConnection
                        ? url ? tr("Create or resume a Dot in your service, then refresh the directory.")
                        : tr("Create or resume a Dot at chatgpt.com/dots, then refresh the directory.")
                        : tr(
                            "Your messages go to a personal Dot in its existing room. A Dot can act on your requests.",
                          )
                      : localAccount && (!data.token || retry)
                        ? tr("Confirm in your browser. Connecting sends no messages.")
                        : tr(
                          "Connecting sends no messages. You can change the default before you chat.",
                        )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!data.loaded && url &&
                    (data.token || data.revision > 0 || !!error) &&
                    selected === null && (
                      <Button
                        className="min-h-11 sm:min-h-9"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={() => {
                          edit(data.secretRevision);
                          fail("");
                        }}
                      >
                        {tr("Edit credentials")}
                      </Button>
                    )}
                  {!data.loaded && localAccount && (data.token || retry) && (
                    <Button className="min-h-11 sm:min-h-9" variant="ghost" disabled={!!busy}
                      onClick={() => begin(data, retry ? "device" : "browser")}>
                      {retry ? tr("Use a device code") : tr("Switch account")}
                    </Button>
                  )}
                  <Button
                    className="min-h-11 sm:min-h-9"
                    variant={data.loaded ? "outline" : "default"}
                    disabled={!!busy}
                    onClick={() => localAccount && retry && !data.loaded ? begin(data, "browser") : act("refresh")}
                  >
                    {busy === "refresh"
                      ? data.loaded
                        ? tr("Loading…")
                        : tr("Connecting…")
                      : data.loaded
                        ? tr("Refresh directory")
                        : localAccount && (!data.token || retry)
                        ? tr("Sign in with ChatGPT")
                        : tr("Connect Dots")}
                  </Button>
                </div>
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
          {!firstConnection && (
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
                    label: d.paused
                      ? tr("{name} (paused)", { name: d.name })
                      : d.name,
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
      const { state, error, selected } = useCore();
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
          key={JSON.stringify([state.identity.nodeId, selected, endpoint])}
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
