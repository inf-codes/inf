import bell from "@iconify-icons/ph/bell";
import muted from "@iconify-icons/ph/bell-slash";
import { Button } from "@inf.codes/ui/components/button";
import { Label } from "@inf.codes/ui/components/label";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { Icon, useCore, useI18n } from "@inf.codes/ui-runtime";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Access, permission, randomId, type Session } from "./client";
import { type Choice, levels, pluginId, type Status } from "./model";

const options = Object.entries(levels).map(([value, label]) => ({
  value,
  label,
}));
const labels = { desktop: "Desktop", web: "Browser", mobile: "Mobile" };

function useStatus(session: Session, chatId?: string) {
  const { query } = useCore();
  const [data, setData] = useState<Status>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const read = useCallback(
    () =>
      query<Status>("plugin.call", {
        plugin: pluginId,
        method: "status",
        params: { device: session.device, chatId },
      }),
    [query, session, chatId],
  );
  const refresh = useSettingsRefresh({
    enabled: true,
    read,
    interval: 15_000,
    onData: setData,
    onError: () =>
      setError("Could not load notifications. Check your connection."),
  });
  async function submit(method: string, params: Record<string, unknown>) {
    if (!mounted.current || busy) return false;
    setBusy(true);
    setError("");
    try {
      const result = await query<{ queued?: boolean }>("plugin.call", {
        plugin: pluginId,
        method,
        params,
      });
      if (result.queued === false) throw Error();
      if (mounted.current) session.wake?.(true);
      return true;
    } catch {
      setError(
        method === "notifications.test"
          ? "Could not queue the test. Check this device and its channel."
          : "Could not save this change. Check the latest settings and try again.",
      );
      return false;
    } finally {
      setBusy(false);
      if (mounted.current) refresh();
    }
  }
  const problem = error && (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive"
    >
      {error}
      <Button
        variant="outline"
        type="button"
        onClick={() => {
          setError("");
          refresh();
        }}
      >
        Refresh
      </Button>
    </div>
  );
  return { data, problem, busy, submit };
}

export function ChatLevel({
  session,
  chatId,
  delegated,
}: {
  session: Session;
  chatId: string;
  delegated: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { data, busy, submit, problem } = useStatus(session, chatId);
  const [open, toggle] = useState(false);
  const own = data?.own ?? "inherit";
  const child = data?.settings.childLevel;
  const fallback =
    (delegated && child && child !== "inherit"
      ? child
      : data?.settings.defaultLevel) ?? "all";
  const level = own === "inherit" ? fallback : own;
  const label = data
    ? `${tr("Chat notifications")} · ${tr(levels[level])}`
    : tr("Chat notifications");
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title={label}
            aria-label={tr("Chat notifications")}
            aria-description={data ? tr(levels[level]) : undefined}
            className="text-dim max-[721px]:size-9"
          />
        }
      >
        <Icon glyph={level === "muted" ? muted : bell} size={16} />
      </PopoverTrigger>
      <PopoverContent className="max-w-[calc(100vw-2rem)] gap-1 p-3">
        <PopoverTitle>{tr("Chat notifications")}</PopoverTitle>
        {problem}
        {data ? (
          <div className="grid gap-1">
            {[
              {
                value: "inherit",
                label: `${tr("Default")} · ${tr(levels[fallback])}`,
              },
              ...options.map((item) => ({ ...item, label: tr(item.label) })),
            ].map((item) => (
              <Button
                type="button"
                key={item.value}
                variant={own === item.value ? "secondary" : "ghost"}
                aria-pressed={own === item.value}
                className="min-h-10 justify-start whitespace-normal text-start"
                disabled={busy}
                onClick={async () => {
                  if (
                    own === item.value ||
                    (await submit("level", { chatId, level: item.value }))
                  )
                    toggle(false);
                }}
              >
                {item.label}
              </Button>
            ))}
            <p className="ui-hint mt-1">
              {tr("Needs input includes questions, approvals and errors.")}
            </p>
          </div>
        ) : (
          !problem && <p role="status">{tr("Loading…")}</p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function Toggle({
  title,
  checked,
  busy,
  save,
}: {
  title: string;
  checked: boolean;
  busy: boolean;
  save: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <Label
      htmlFor={id}
      className="flex min-h-11 items-center justify-between gap-4 py-2 leading-5"
    >
      {title}
      <Switch
        id={id}
        checked={checked}
        disabled={busy}
        onCheckedChange={save}
      />
    </Label>
  );
}

function LevelField({
  title,
  value,
  save,
  busy,
  inherit,
}: {
  title: string;
  value: Choice;
  busy: boolean;
  save: (value: string) => void;
  inherit?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const choices = options.map((item) => ({ ...item, label: tr(item.label) }));
  const id = useId();
  return (
    <div className="ui-row">
      <Label htmlFor={id} className="flex-1">
        {title}
      </Label>
      <SelectField
        id={id}
        aria-label={title}
        className="h-10 w-full sm:h-8 sm:w-48"
        disabled={busy}
        value={value}
        items={
          inherit
            ? [{ value: "inherit", label: tr("Same as default") }, ...choices]
            : choices
        }
        onValueChange={save}
      />
    </div>
  );
}

export function Settings({
  node,
  session,
}: {
  node: string;
  session: Session;
}) {
  const { t: tr, locale } = useI18n("ui");
  const { channel, device, client } = session;
  const mobile = channel === "mobile";
  const { local } = useCore();
  const { data, busy, submit, problem } = useStatus(session);
  const [access, setAccess] = useState<Access["permission"]>();
  const [requesting, setRequesting] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let live = true;
    const check = () =>
      void permission(local, channel).then((info) => {
        if (live) setAccess(info.permission);
      });
    check();
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
    };
  }, [local, channel]);

  if (!data)
    return problem || <p role="status">{tr("Loading notifications…")}</p>;
  const { settings, devices, lastPush } = data;
  const registered = devices.some((row) => row.current);
  const enabled = settings[`${channel}Enabled`];
  function save(field: string, value: boolean | string) {
    setMessage("");
    void submit("configure", {
      expectedRevision: settings.revision,
      field,
      value,
    });
  }
  async function allow() {
    setMessage("");
    setRequesting(true);
    try {
      const info = await permission(local, channel, true);
      setAccess(info.permission);
      if (info.permission === "granted" && mobile) {
        if (!info.token)
          setMessage(
            "Expo could not register this device. Try again on a configured physical device.",
          );
        else
          await submit("register", { nodeId: node, device, token: info.token });
      }
      session.wake?.(true);
    } catch {
      setMessage("Could not request permission on this device.");
    } finally {
      setRequesting(false);
    }
  }
  const ready = access === "granted" && (!mobile || registered);
  const disabled = busy || requesting;
  return (
    <div className="grid min-w-0 gap-5">
      {problem}
      <section>
        <h3 className="ui-heading">{tr("Delivery channels")}</h3>
        <p className="ui-hint mb-2 mt-1">
          {tr(
            "These settings apply to this computer. Alerts never include chat titles, messages or error details.",
          )}
        </p>
        <div className="ui-group">
          {(["desktop", "web", "mobile"] as const).map((item) => (
            <Toggle
              key={item}
              title={tr(`${labels[item]} notifications`)}
              checked={settings[`${item}Enabled`]}
              busy={disabled}
              save={(value) => save(`${item}Enabled`, value)}
            />
          ))}
          <Toggle
            title={tr("Notify the device you’re using first")}
            checked={settings.activeDeviceFirst}
            busy={disabled}
            save={(value) => save("activeDeviceFirst", value)}
          />
        </div>
        <p className="ui-hint mt-2">
          {tr(
            "When a recently used channel confirms delivery, the others wait 90 seconds and skip chats you’ve read.",
          )}
        </p>
      </section>
      <section>
        <h3 className="ui-heading">
          {mobile
            ? tr("This mobile device")
            : channel === "desktop"
              ? tr("This desktop app")
              : tr("This browser")}
        </h3>
        <p className="ui-hint my-2" role="status">
          {!enabled
            ? tr(
                `Turn on ${labels[channel].toLowerCase()} notifications above to receive alerts here.`,
              )
            : !access
              ? tr("Checking permission…")
              : access === "unavailable"
                ? channel === "web"
                  ? tr("Use a supported browser over HTTPS or localhost.")
                  : tr("System notifications are unavailable in this app.")
                : access === "denied"
                  ? tr(
                      "Notifications are blocked. Allow them in system or browser settings and return here.",
                    )
                  : mobile
                    ? registered
                      ? tr("This device is registered with Expo.")
                      : tr(
                          "Register this device to receive alerts through Expo even when inf.codes is closed.",
                        )
                    : ready
                      ? tr(
                          "Notifications are allowed while inf.codes is running.",
                        )
                      : tr(
                          "Allow system notifications to receive chat updates here.",
                        )}
        </p>
        {enabled &&
          (access === "default" || access === "granted") &&
          (ready ? (
            <Button
              type="button"
              variant="outline"
              className="settings-action min-h-10"
              disabled={disabled}
              onClick={async () => {
                setMessage("");
                if (
                  await submit("notifications.test", {
                    channel,
                    client,
                    nodeId: node,
                    device,
                    operationId: randomId(),
                  })
                )
                  setMessage(
                    "Test queued for this device. Your system controls how it appears.",
                  );
              }}
            >
              {tr("Send test notification")}
            </Button>
          ) : (
            <Button
              type="button"
              className="settings-action min-h-10"
              disabled={disabled}
              onClick={allow}
            >
              {mobile && access === "granted"
                ? tr("Register this device")
                : tr("Allow notifications")}
            </Button>
          ))}
        {message && (
          <p className="ui-hint mt-2" role="status">
            {message}
          </p>
        )}
      </section>
      <section>
        <h3 className="ui-heading mb-2">{tr("Chat activity")}</h3>
        <div className="ui-group">
          <LevelField
            title={tr("Default notifications")}
            value={settings.defaultLevel}
            busy={disabled}
            save={(value) => save("defaultLevel", value)}
          />
          <LevelField
            title={tr("Inf Control turns")}
            value={settings.childLevel}
            busy={disabled}
            inherit
            save={(value) => save("childLevel", value)}
          />
        </div>
        <p className="ui-hint mt-2">
          {tr(
            "Needs input includes questions, approvals and errors. All activity also includes finished turns. Use the bell in a chat to override these defaults.",
          )}
        </p>
      </section>
      {(!!devices.length || lastPush) && (
        <section>
          <h3 className="ui-heading mb-2">{tr("Registered mobile devices")}</h3>
          {devices.length ? (
            <div className="ui-group">
              {devices.map((row) => (
                <div key={row.id} className="ui-row">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">
                      {row.current
                        ? tr("This device")
                        : `Mobile device · ${row.id.slice(0, 6)}`}
                    </div>
                    <p className="ui-hint">
                      {tr("Registered")}{" "}
                      {new Date(row.registeredAt).toLocaleDateString(locale)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-10"
                    disabled={disabled}
                    aria-label={
                      row.current
                        ? tr("Remove this device")
                        : `Remove mobile device ${row.id.slice(0, 6)}`
                    }
                    onClick={() => {
                      setMessage("");
                      void submit("remove", { id: row.id });
                    }}
                  >
                    {tr("Remove")}
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p className="ui-hint">{tr("No devices registered.")}</p>
          )}
          {lastPush && (
            <p className="ui-hint mt-2">
              {lastPush === "accepted"
                ? tr("Expo accepted the last push.")
                : tr("Expo did not confirm the last push.")}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
