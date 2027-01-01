import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  Bot,
  ChevronDown,
  LoaderCircle,
  Monitor,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import { formatTimeLimit } from "@inf.codes/ui/lib/time-limit";
import {
  defineView,
  errorMessage,
  type Network,
  type PageProps,
  type Snapshot,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

type Tool = {
  plugin: string;
  version: string;
  bindingRevision?: number;
  binary: string;
  path: string | null;
  suggested: string | null;
  configured: boolean;
  operations: Record<string, { args: string[]; timeoutMs?: number }>;
};
type Check = {
  signedIn?: boolean;
  authType?: string;
  models: { id: string; name: string; default: boolean }[];
};
type Preferences = { revision: number; model: string };
type Choice = {
  defaultRevision: number;
  providerId: string;
  suggestedProviderId?: string;
};
const codex = "inf.provider-codex";
const antigravity = "inf.provider-antigravity";
const freehand = "inf.provider-freehand";

function Connection({
  identity,
  tool,
  reload,
  active: pageActive,
}: {
  identity: Pick<Network, "nodeId" | "networkId">;
  tool: Tool;
  reload: () => Promise<void>;
  active: boolean;
}) {
  const { t: tr, locale } = useI18n("ui");
  const { local, call, selected, metadata, state } = useCore();
  const request = selected === null ? call : local;
  const plugin = <T,>(plugin: string, method: string, params: object) =>
    request<T>("plugin.call", { plugin, method, params });
  const [draftPath, setPath] = useState<string>();
  const path = draftPath ?? tool.path ?? tool.suggested ?? "";
  const [prefs, setPrefs] = useState<Preferences>();
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [savedRevision, setSaved] = useState<number>();
  const saved =
    savedRevision !== undefined && savedRevision === prefs?.revision;
  const [readError, report] = useState("");
  const isCodex = tool.plugin === codex;
  const isAntigravity = tool.plugin === antigravity;
  const isFreehand = tool.plugin === freehand;
  const hasCatalog = isAntigravity || isFreehand;
  const supported = isCodex || hasCatalog;
  const catalogMethod = hasCatalog ? "catalog" : "check";
  const changed = path.trim() !== tool.path;
  const busy = Boolean(progress);
  const binary = { plugin: tool.plugin, binary: tool.binary };
  const key = (bindingRevision = tool.bindingRevision) =>
    metadata.key(
      identity,
      { id: tool.plugin, version: tool.version, bindingRevision },
      catalogMethod,
    );
  const snapshot = () =>
    supported && tool.configured && !changed
      ? metadata.peek<Check>(key())
      : undefined;
  const check = useSyncExternalStore(metadata.subscribe, snapshot, snapshot);
  const preferences = useCallback(
    () =>
      local<Preferences>("plugin.call", {
        plugin: codex,
        method: "preferences",
        params: {},
      }),
    [local],
  );
  function receive(next: Preferences) {
    setPrefs((last) => (last && last.revision > next.revision ? last : next));
    report("");
  }
  const refresh = useSettingsRefresh({
    enabled: pageActive && isCodex,
    cursor: selected === null ? state?.cursor : undefined,
    interval: selected === null ? undefined : 5000,
    read: preferences,
    onData: receive,
    onError: (reason) => report(errorMessage(reason)),
  });
  async function run(label: string, action: () => Promise<void>) {
    setError("");
    setProgress(label);
    setSaved(undefined);
    try {
      await action();
    } catch (error) {
      setError(errorMessage(error));
      refresh();
    } finally {
      setProgress("");
    }
  }
  async function connect() {
    let revision = tool.bindingRevision;
    const rebind = !tool.configured || changed;
    if (rebind) {
      const bound = await request<{ bindingRevision?: number }>(
        "binaries.bind",
        {
          ...binary,
          path: path.trim(),
        },
      );
      metadata.invalidate(key());
      revision = bound.bindingRevision;
      await reload();
      setPath(undefined);
    }
    if (supported) {
      setProgress(
        isCodex
          ? "Checking Codex…"
          : isFreehand
            ? "Checking Freehand…"
            : "Checking Antigravity…",
      );
      await metadata.load(
        key(revision),
        async () => {
          const reply = await local<Check>("plugin.call", {
            plugin: tool.plugin,
            method: catalogMethod,
            params: {},
          });
          if (!Array.isArray(reply?.models))
            throw Error("Invalid model catalog");
          return reply;
        },
        // A new binding has its own cache key. The composer may already
        // have filled it while Settings was reloading the executable list.
        !rebind,
      );
      if (isCodex) receive(await preferences());
    }
  }
  const mainAction =
    tool.configured && !changed
      ? "Check connection"
      : supported
        ? "Connect & check"
        : "Connect";
  const active = tool.configured && !changed;
  const reconnect = !tool.configured && !!tool.path;
  const limit = formatTimeLimit(
    (tool.operations.session ?? tool.operations.prompt)?.timeoutMs,
    locale,
  );
  const connected = hasCatalog ? !!check && !error : check?.signedIn;
  let status = tr(
    tool.configured
      ? "Configured"
      : reconnect
        ? "Reconnect required"
        : "Not configured",
  );
  if (check && isCodex)
    status = tr(
      !check.signedIn
        ? "Sign in required"
        : check.authType === "chatgpt"
          ? "Signed in · ChatGPT"
          : "Signed in",
    );
  if (check && hasCatalog && connected)
    status = tr("Connected · {count} models", { count: check.models.length });
  return (
    <div className="ui-reveal mt-4 min-w-0 rounded-xl border border-border bg-background p-3">
      <Badge
        variant={connected ? "secondary" : "outline"}
        className={connected ? "bg-selected text-brand" : ""}
      >
        {status}
      </Badge>
      <p className="mt-1 mb-4 text-[13px] text-muted-foreground">
        {reconnect ? (
          tr(
            "The previous approval no longer applies. Check the executable path before reconnecting.",
          )
        ) : isAntigravity ? (
          active && !error ? (
            tr("Uses the Antigravity account on this computer.")
          ) : (
            <>
              {tr("Run")} <code>agy login</code>{" "}
              {tr("in Terminal to sign in on this computer.")}
            </>
          )
        ) : isFreehand ? (
          <>
            {!connected && (
              <>
                {tr("Run")} <code>freehand login</code>{" "}
                {tr("in Terminal to sign in on this computer.")}{" "}
              </>
            )}
            {tr("Choose Freehand in the chat’s model picker.")}
          </>
        ) : isCodex ? (
          tr(
            "Uses the local Codex CLI account. Checking lists models without sending a prompt. Chats start read-only. You can allow workspace edits for one message.",
          )
        ) : tool.binary === "agent" ? (
          tr("Choose a local agent that accepts ACP over standard input.")
        ) : (
          tr("Uses the CLI installed on this computer with its local account.")
        )}
        {limit &&
          " " + tr("Each request can run for up to {limit}.", { limit })}
      </p>
      <Label htmlFor={`${tool.plugin}-path`} className="mb-2 text-[13px]">
        {tr("Executable path")}
      </Label>
      <Input
        id={`${tool.plugin}-path`}
        value={path}
        disabled={busy}
        placeholder={`/path/to/${tool.binary}`}
        onChange={(event) => {
          setError("");
          const value = event.target.value;
          setPath(
            value === (tool.path ?? tool.suggested ?? "") ? undefined : value,
          );
        }}
        className="h-9 font-mono"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(!active || supported) && (
          <Button
            disabled={!path.trim() || busy}
            onClick={() => run("Connecting…", connect)}
          >
            {tr(progress || mainAction)}
          </Button>
        )}
        {tool.suggested && path !== tool.suggested && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setPath(tool.suggested ?? "");
            }}
          >
            {tr("Use detected path")}
          </Button>
        )}
        {tool.configured && (
          <Button
            variant="ghost"
            disabled={busy}
            className="ml-auto"
            onClick={() =>
              run("Disconnecting…", async () => {
                await request("binaries.unbind", binary);
                metadata.invalidate(key());
                await reload();
                setPath(undefined);
              })
            }
          >
            {tr("Disconnect")}
          </Button>
        )}
      </div>
      {(error || readError) && (
        <p role="alert" className="mt-3 text-danger wrap-anywhere">
          {error || readError}
        </p>
      )}
      {isCodex && check && !check.signedIn && (
        <p role="status" className="mt-3">
          {tr("Run")} <code>codex login</code>{" "}
          {tr("in Terminal, then check the connection again.")}
        </p>
      )}
      {isCodex && active && prefs && (
        <div className="mt-4 border-t border-border pt-4">
          <div className="mb-2 flex items-center justify-between gap-3">
            <Label htmlFor="codex-model">{tr("Model")}</Label>
            <span className="text-xs text-muted-foreground" role="status">
              {saved
                ? tr("Model saved")
                : check
                  ? tr("{count} models", { count: check.models.length })
                  : tr("Check connection to load models")}
            </span>
          </div>
          <SelectField
            id="codex-model"
            className="w-full"
            aria-label={tr("Model")}
            value={prefs.model}
            disabled={busy || !check?.models.length}
            items={[
              { value: "", label: "Codex default" },
              ...(prefs.model &&
              !check?.models.some((m) => m.id === prefs.model)
                ? [{ value: prefs.model, label: prefs.model }]
                : []),
              ...(check?.models ?? []).map((m) => ({
                value: m.id,
                label: m.name + (m.default ? " · default" : ""),
              })),
            ]}
            onValueChange={(model) => {
              void run("Saving…", async () => {
                const updated = await plugin<Preferences>(codex, "configure", {
                  model,
                  expectedRevision: prefs.revision,
                });
                receive(updated);
                setSaved(updated.revision);
              });
            }}
          />
        </div>
      )}
    </div>
  );
}

type Installed = Snapshot["plugins"];
type Machine = {
  id: string | null;
  name: string;
  online: boolean;
  identity?: Pick<Network, "nodeId" | "networkId">;
};
const kinds: Record<string, string> = {
  [codex]: "Codex App Server",
  [antigravity]: "Antigravity CLI",
  [freehand]: "Freehand CLI",
  "inf.provider-claude": "Claude Code CLI",
  "inf.provider-acp": "ACP",
};

// A CLI can be installed from a terminal while the app stays open. Trigger
// local discovery on return, even if Settings has never been opened.
function DiscoverOnFocus() {
  const { state, selected, local } = useCore();
  const missing =
    selected === null &&
    state?.plugins.some(
      (p) =>
        p.provider &&
        p.id !== "inf.provider-acp" &&
        p.enabled !== false &&
        p.configured === false &&
        !p.bindingRevision,
    );
  useEffect(() => {
    if (!missing) return;
    let checking = false;
    const scan = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        await local("binaries.discover", {});
      } catch {
        // Settings exposes errors on an explicit check, including older hosts.
      } finally {
        checking = false;
      }
    };
    window.addEventListener("focus", scan);
    return () => window.removeEventListener("focus", scan);
  }, [local, missing]);
  return null;
}

function availability(
  enabled: boolean,
  configured: boolean | undefined,
  binaries: Tool[],
) {
  if (!enabled) return "Disabled";
  if (configured) return "Available";
  if (configured === undefined) return "Enabled";
  const tool = binaries.length === 1 && binaries[0];
  if (!tool) return "Not configured";
  if (tool.path) return "Reconnect required";
  if (tool.bindingRevision) return "Disconnected";
  if (tool.binary === "agent") return "Not configured";
  return tool.suggested ? "Detected" : "Not found";
}
function MachinePage({
  machine,
  active,
}: {
  machine: Machine;
  active: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { state, selected, call, local, error: offline } = useCore();
  const [tools, setTools] = useState<Tool[]>([]);
  const [entries, setEntries] = useState<Installed>([]);
  const [expanded, show] = useState<string>();
  const [choice, choose] = useState<Choice>();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [readError, report] = useState("");
  const { identity } = machine;
  const current = selected === machine.id;
  const available = machine.online && active && !(current && offline);
  const installed = (current ? (state?.plugins ?? []) : entries).filter(
    (p) => p.provider,
  );
  const providers = installed.flatMap((p) =>
    p.provider && p.enabled !== false && p.configured !== false
      ? [p.provider]
      : [],
  );
  const native = installed.filter(
    (p) => p.required === false || tools.some((tool) => tool.plugin === p.id),
  );
  const suggested = providers.find(
    (provider) => provider.id === choice?.suggestedProviderId,
  );
  const bindings = installed
    .map((p) => [p.id, p.version, p.enabled, p.bindingRevision].join(":"))
    .join();
  const read = useCallback(
    <T,>(method: string, params: Record<string, unknown>) =>
      machine.id === null
        ? local<T>(method, params)
        : local<T>("network.call", { peer: machine.id, method, params }),
    [machine.id, local],
  );
  const preferences = useCallback(
    () =>
      Promise.all([
        current ? [] : read<Installed>("plugins.list", {}),
        read<Choice>("plugin.call", {
          plugin: "inf.conversation",
          method: "getProvider",
          params: {},
        }),
      ]),
    [current, read],
  );
  const refresh = useSettingsRefresh({
    enabled: available,
    cursor: current ? state?.cursor : undefined,
    interval: current ? undefined : 5000,
    read: preferences,
    onData([list, pref]) {
      if (!current) setEntries(list);
      choose(pref);
      report("");
    },
    onError: (reason) => report(errorMessage(reason)),
  });
  // binaries.list probes the filesystem. Only re-read it for actual local
  // binding changes or explicit user actions, never for a chat event.
  useEffect(() => {
    if (!available || machine.id !== null) return;
    let active = true;
    void local<Tool[]>("binaries.list", {}).then(
      (list) => {
        if (active) setTools(list);
      },
      (reason) => {
        if (active) setError(errorMessage(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [available, machine.id, local, bindings]);
  async function reload(discovered?: Tool[]) {
    refresh();
    if (machine.id === null)
      setTools(discovered ?? (await local<Tool[]>("binaries.list", {})));
  }
  async function change(
    id: string,
    method?: string,
    params: Record<string, unknown> = {},
  ) {
    if (!available || pending) return;
    setError("");
    setPending(id);
    try {
      const request = current ? call : read;
      if (method === "binaries.discover") {
        await reload(await request<Tool[]>(method, params));
        return;
      }
      if (method) await request(method, params);
      if (method === "plugins.enable" && expanded === id) show(undefined);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
      refresh();
    } finally {
      setPending("");
    }
  }
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-(length:--text-ui) text-muted-foreground">
          {!machine.online
            ? `${machine.name} is offline. Reconnect to change its settings.`
            : machine.id === null
              ? tr(
                  "Inf detects Codex, Claude Code, Antigravity and Freehand automatically.",
                )
              : `Agents on ${machine.name}`}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-10 shrink-0 sm:size-8"
          disabled={!available || !!pending}
          aria-label={tr("Check installed CLIs")}
          title={tr("Check installed CLIs")}
          onClick={() =>
            void change(
              "refresh-list",
              machine.id === null
                ? "binaries.discover"
                : current
                  ? "plugins.list"
                  : undefined,
            )
          }
        >
          <RotateCw
            aria-hidden
            className={
              pending === "refresh-list" ? "motion-safe:animate-spin" : ""
            }
          />
        </Button>
      </div>
      {(error || readError) && (
        <p role="alert" className="text-(length:--text-ui) text-destructive">
          {error || readError}
        </p>
      )}
      <ul className="ui-group @container m-0 list-none">
        {native.map(
          ({ id, provider, required, enabled = true, configured }) => {
            const name = provider?.name ?? id;
            const visible = expanded === id && enabled && machine.online;
            const binaries = tools.filter((tool) => tool.plugin === id);
            return (
              <li key={id} className="py-4">
                <section aria-label={name}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-2 @min-[21rem]:gap-x-3">
                    {providerMark(id) ?? (
                      <Bot aria-hidden className="size-4 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p
                        className="text-sm font-medium [overflow-wrap:anywhere]"
                        title={name}
                      >
                        {name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {kinds[id] ?? name} ·{" "}
                        {tr(availability(enabled, configured, binaries))}
                      </p>
                    </div>
                    {machine.online && enabled && !!binaries.length && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-10 gap-1 px-2 text-(length:--text-ui) @max-[21rem]:bg-muted sm:h-8"
                        aria-expanded={visible}
                        aria-label={tr("Configure {name}", { name })}
                        onClick={() => show(visible ? undefined : id)}
                      >
                        {tr("Configure")}
                        <ChevronDown
                          className="size-3.5 motion-safe:transition-transform ease-ui in-aria-expanded:rotate-180"
                          aria-hidden
                        />
                      </Button>
                    )}
                    {required === false && (
                      <span className="relative flex items-center">
                        {pending === id && (
                          <LoaderCircle
                            className="absolute right-full mr-1 size-4 motion-safe:animate-spin"
                            aria-hidden
                          />
                        )}
                        <Switch
                          checked={enabled}
                          disabled={!available || !!pending}
                          aria-label={name}
                          title={tr(
                            enabled ? "Disable {name}" : "Enable {name}",
                            { name },
                          )}
                          aria-busy={pending === id}
                          onCheckedChange={(next) =>
                            void change(id, "plugins.enable", {
                              id,
                              enabled: next,
                            })
                          }
                        />
                      </span>
                    )}
                  </div>
                  {id === freehand && (
                    <p className="mt-2 text-[13px] text-muted-foreground">
                      {tr(
                        "Freehand runs commands with your account’s full permissions without asking first. Confirm full access separately in each chat.",
                      )}
                    </p>
                  )}
                  {visible &&
                    identity &&
                    binaries.map((tool) => (
                      <Connection
                        key={tool.binary}
                        identity={identity}
                        tool={tool}
                        reload={reload}
                        active={available}
                      />
                    ))}
                </section>
              </li>
            );
          },
        )}
      </ul>
      {choice && (
        <div className="ui-row">
          <Label htmlFor="default-provider">{tr("Default provider")}</Label>
          <SelectField
            aria-label={tr("Default provider")}
            id="default-provider"
            value={choice.providerId}
            disabled={!available || !!pending}
            className="h-10 w-full sm:h-8 sm:w-fit"
            placeholder={
              suggested
                ? `Automatic · ${suggested.name}`
                : tr("Unavailable — choose another provider")
            }
            items={providers.map((p) => ({
              value: p.id,
              label: p.name,
              icon: providerMark(p.id),
            }))}
            onValueChange={(providerId) =>
              void change("default", "plugin.call", {
                plugin: "inf.conversation",
                method: "setDefaultProvider",
                params: {
                  providerId,
                  expectedRevision: choice.defaultRevision,
                },
              })
            }
          />
        </div>
      )}
    </>
  );
}

function Providers({ active }: PageProps) {
  const { t: tr } = useI18n("ui");
  const { local, state, selected } = useCore();
  const [target, setTarget] = useState(selected);
  const [network, setNetwork] = useState<Network>();
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const load = () =>
      local<Network>("network.list", {}).then(
        (value) => {
          if (!stopped && Array.isArray(value?.peers)) setNetwork(value);
        },
        () => {},
      );
    void load();
    const timer = setInterval(load, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, local]);
  const machines: Machine[] = network
    ? [
        ...(network.mobile
          ? []
          : [
              {
                id: null,
                identity: network,
                name: network.configured
                  ? network.deviceId
                  : tr("This computer"),
                online: true,
              },
            ]),
        ...network.peers
          .filter((p) => p.role === "node")
          .map((p) => ({ id: p.deviceId, name: p.deviceId, online: p.online })),
      ]
    : [
        {
          id: selected,
          identity: selected === null ? state?.identity : undefined,
          name: selected ?? state?.identity.deviceId ?? tr("This computer"),
          online: true,
        },
      ];
  const machine = machines.find((m) => m.id === target) ?? machines[0];
  if (!machine)
    return (
      <p role="status" className="ui-empty">
        {tr("Connect a computer to manage providers.")}
      </p>
    );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
      <SelectField
        aria-label={tr("Computer")}
        className="h-10 w-full sm:h-8 sm:w-fit"
        value={machine.id ?? ""}
        onValueChange={(id) => setTarget(id || null)}
        items={machines.map((m) => ({
          value: m.id ?? "",
          icon: <Monitor aria-hidden />,
          label: m.name + (m.online ? "" : " · Offline"),
        }))}
      />
      <MachinePage
        key={JSON.stringify([state?.identity.networkId, machine.id])}
        machine={machine}
        active={active}
      />
    </div>
  );
}

export default defineView((ui) => {
  ui.slots.add("workbench.tools/v1", DiscoverOnFocus);
  const area = "settings.pages/v1";
  const page = ui.pages.register({ area, id: "providers", render: Providers });
  ui.navigation.add(area, {
    id: "providers",
    label: "Providers",
    order: -10,
    page,
  });
});
