import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  navigateTo,
  type Plugin,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import {
  AppWindow,
  Check,
  CircleAlert,
  Download,
  FolderOpen,
  Globe,
  LoaderCircle,
  Monitor,
  RotateCw,
  ShieldCheck,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Selection } from "@inf.codes/ui/components/selection";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { chats, useChatComposer } from "../chats/model";
import { useComputers } from "../devices/display";
import {
  active as activeTurn,
  type Provider,
  readProviders,
  readTurn,
} from "../providers/model";
import { useWorkbench } from "../workbench/context";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  type Actions,
  ownerKey,
  plugin,
  type Route,
  readWindows,
  reviewKey,
  type Status,
  supported,
  type Tool,
  tabTools,
  useAction,
  useCatalog,
  useStatus,
  windowTools,
} from "./model";
import { Access } from "./session";

const fieldClass = "h-10 w-full sm:h-9";

function Driver({
  status,
  computer,
  actions,
}: {
  status: Status;
  computer: string;
  actions: Actions;
}) {
  const { t } = useTranslation(plugin);
  const { phase, platform, arch, version, progress, installed, permissions } =
    status;
  const busy = ["downloading", "verifying", "checking"].includes(phase);
  const os = (
    { macos: "macOS", linux: "Linux", windows: "Windows" } as Record<
      string,
      string
    >
  )[platform];
  return (
    <section className="ui-card grid gap-3 p-4" aria-label={t("driver")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="ui-heading flex items-center gap-2">
            {t("driver")}{" "}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
              {version}
            </span>
          </h3>
          <p
            role="status"
            className="ui-hint mt-1 flex flex-wrap items-center gap-x-1.5 tabular-nums"
          >
            {busy && (
              <LoaderCircle
                aria-hidden="true"
                className="size-4 motion-safe:animate-spin"
              />
            )}
            {phase === "ready" && (
              <Check aria-hidden="true" className="size-4" />
            )}
            {t(`phase.${phase}`, { percent: progress })}
            <span aria-hidden="true">·</span>
            {os ?? platform} {arch === "aarch64" ? "ARM64" : arch}
          </p>
        </div>
        {!busy && phase !== "unsupported" && (
          <Button
            className="min-h-10 w-full max-w-full whitespace-normal sm:min-h-9 sm:w-auto"
            variant={installed ? "outline" : "default"}
            disabled={!!actions.busy || actions.error === "unknown"}
            onClick={() => void actions.run(installed ? "check" : "install")}
          >
            {installed ? (
              <RotateCw aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
            {t(
              installed
                ? phase === "installed"
                  ? "check"
                  : "recheck"
                : phase === "failed"
                  ? "retry"
                  : "install",
            )}
          </Button>
        )}
      </div>
      {phase === "downloading" && (
        <progress
          aria-label={t("install")}
          max={100}
          value={progress}
          className="h-1.5 w-full accent-foreground"
        />
      )}
      {!installed && !busy && phase !== "unsupported" && (
        <p className="ui-hint">{t("driverHint")}</p>
      )}
      {phase === "unsupported" && (
        <p className="ui-hint">{t("requirements")}</p>
      )}
      {installed && os && (
        <details open={phase === "permissions"} className="min-w-0">
          <summary className="cursor-pointer rounded-sm py-1 font-medium focus-visible:outline-2 focus-visible:outline-ring">
            {t("permissionsTitle")}
          </summary>
          <div className="mt-1 grid gap-2">
            {permissions.map(({ name, granted }) => (
              <div key={name} className="flex flex-wrap justify-between gap-1">
                {t(`permission.${name}`)}
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  {granted ? (
                    <Check className="size-4" aria-hidden="true" />
                  ) : (
                    <CircleAlert className="size-4" aria-hidden="true" />
                  )}
                  {t(granted ? "granted" : "denied")}
                </span>
              </div>
            ))}
            <p className="ui-hint">{t(platform, { computer })}</p>
          </div>
        </details>
      )}
    </section>
  );
}

function providerName(providers: Provider[], id: string) {
  const match = providers.find((p) => p.id === id);
  if (!match) return id;
  return providers.some((p) => p.id !== id && p.name === match.name)
    ? `${match.name} · ${id}`
    : match.name;
}

function BrowserExtension({
  status,
  computer,
  local,
  actions,
}: {
  status: Status;
  computer: string;
  local: boolean;
  actions: Actions;
}) {
  const { t } = useTranslation(plugin);
  const [extension, setExtension] = useState<{
    folder: string;
    prepared: string;
  }>();
  const [opening, setOpening] = useState<"opening" | "failed">();
  const busy =
    !!actions.busy || actions.error === "unknown" || opening === "opening";

  function prepare() {
    setExtension(undefined);
    setOpening(undefined);
    void actions.run("extension", {}, (v) => {
      if (
        !isObject(v) ||
        typeof v.folder !== "string" ||
        !/^computer-use\/extension-[0-9a-f]{12}$/.test(v.folder) ||
        typeof v.prepared !== "string" ||
        !/^[0-9a-f]{32}$/.test(v.prepared)
      )
        throw Error("failed");
      setExtension({ folder: v.folder, prepared: v.prepared });
    });
  }

  return (
    <section className="ui-card grid min-w-0 gap-3 p-4">
      <h3 className="ui-heading">{t("extension")}</h3>
      <p className="ui-hint">{t("extensionHint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-10"
          variant="outline"
          disabled={busy}
          onClick={prepare}
        >
          <Download aria-hidden="true" />
          {t("export")}
        </Button>
        {local && extension && (
          <Button
            className="min-h-10"
            variant="outline"
            disabled={busy}
            onClick={(event) => {
              if (!event.isTrusted) return;
              setOpening("opening");
              void invoke("open_computer_use_extension", {
                owner: status.node,
                scope: status.scope,
                prepared: extension.prepared,
              }).then(
                () => setOpening(undefined),
                () => setOpening("failed"),
              );
            }}
          >
            <FolderOpen aria-hidden="true" />
            {t("openFolder")}
          </Button>
        )}
      </div>
      {opening === "failed" && (
        <p role="alert" className="ui-hint">
          {t("openFailed")}
        </p>
      )}
      {extension && (
        <>
          {!local && <p className="ui-hint">{t("locate", { computer })}</p>}
          <code className="min-w-0 rounded-md bg-muted p-2 text-sm select-all [overflow-wrap:anywhere]">
            {extension.folder}
          </code>
          <p className="ui-hint">{t("load")}</p>
        </>
      )}
    </section>
  );
}

function Machine({ status, ...context }: PluginContext & { status: Status }) {
  const { t } = useTranslation(plugin);
  const { state, dispatch } = context;
  const { node, session, phase } = status;
  const computer = useComputers()(node).fullName;
  const actions = useAction(dispatch, status);
  const { run, busy: pending, error } = actions;
  const busy = pending || error === "unknown";
  const { selected, select } = useWorkbench();
  const rows = chats(context).filter(
    ({ nodeId, item }) => nodeId === node && !item.archived,
  );
  const providers = readProviders(state, node).filter(
    (p) => p.enabled && p.available,
  );
  const [choice, setChoice] = useState(
    selected?.nodeId === node ? selected.id : undefined,
  );
  const chatId = rows.find(({ item }) => item.id === choice)?.item.id;
  const [picked, setPicked] = useState<string>();
  const turn = readTurn(state, node, chatId);
  const previous = turn?.choice.provider;
  const active = activeTurn(turn);
  const provider =
    providers.find(({ id }) => id === (picked ?? previous)) ??
    (!picked && providers.length === 1 ? providers[0] : undefined);
  const [route, setRoute] = useState<Route>("auto");
  const [mode, setMode] = useState<"tab" | "window">("window");
  const [windows, setWindows] = useState<ReturnType<typeof readWindows>>();
  const [target, setTarget] = useState<string>();
  const [pairing, setPairing] = useState<{ id: string; code: string }>();
  const [allowed, setAllowed] = useState<Tool[]>([]);
  const tab = mode === "tab";
  const driverReady = phase === "ready";
  const catalog = useCatalog(dispatch, status, chatId, provider, turn?.id);
  const offered = tab ? tabTools : windowTools;
  const limited =
    !!catalog.tools &&
    !catalog.failed &&
    offered.some((tool) => !catalog.tools?.includes(tool));
  const tools = offered.filter(
    (tool) =>
      (tab || status.tools.includes(tool)) &&
      (!catalog.tools || catalog.tools.includes(tool)),
  );
  const enabled =
    !!provider &&
    supported(provider) &&
    (tab || route !== "off") &&
    !catalog.checking &&
    !catalog.failed &&
    (!limited || tools.length > 0);
  const needsRead = tab
    ? (allowed.includes("tabClick") || allowed.includes("tabFill")) &&
      !allowed.includes("tabRead")
    : (allowed.includes("click") || allowed.includes("type")) &&
      !allowed.includes("read");
  const canConnect =
    !needsRead &&
    !active &&
    !!chatId &&
    enabled &&
    allowed.length > 0 &&
    (tab || (driverReady && !!target)) &&
    allowed.every((item) => tools.some((tool) => tool === item));

  if (session)
    return (
      <Access
        key={reviewKey(status.identity, session)}
        status={status}
        session={session}
        dispatch={dispatch}
        computer={computer}
        provider={providerName(providers, session.provider)}
        openChat={() => {
          select({ nodeId: node, id: session.chatId });
          navigateTo("/");
        }}
        chat={
          rows.find(({ item }) => item.id === session.chatId)?.item.title ??
          session.chatId
        }
        code={pairing?.id === session.id ? pairing.code : undefined}
      />
    );

  function connect() {
    if (!chatId || !provider || !canConnect) return;
    setAllowed([]);
    setWindows(undefined);
    setTarget(undefined);
    setPairing(undefined);
    void run(
      "connect",
      {
        chatId,
        provider: provider.id,
        route: tab ? "driver" : route,
        tools: allowed,
        mode,
        ...(target && !tab && { target }),
      },
      (result) => {
        if (
          tab &&
          isObject(result) &&
          typeof result.code === "string" &&
          typeof result.id === "string"
        )
          setPairing({ id: result.id, code: result.code });
      },
    );
  }

  return (
    <>
      <fieldset
        aria-label={t("target")}
        className="ui-segments w-full self-start sm:w-fit"
      >
        {(["window", "tab"] as const).map((value) => (
          <button
            key={value}
            type="button"
            disabled={!!busy}
            aria-pressed={mode === value}
            className="ui-segment min-h-10 gap-1.5 whitespace-normal sm:min-h-8 sm:flex-auto sm:px-3"
            data-active={mode === value ? "" : undefined}
            onClick={() => {
              if (mode !== value) {
                setMode(value);
                setAllowed([]);
                setWindows(undefined);
                setTarget(undefined);
              }
            }}
          >
            {mode === value && (
              <Selection group="computer-use-mode" className="ui-indicator" />
            )}
            {value === "tab" ? (
              <Globe className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AppWindow className="size-4 shrink-0" aria-hidden="true" />
            )}
            {t(value)}
          </button>
        ))}
      </fieldset>
      {tab ? (
        <BrowserExtension
          status={status}
          computer={computer}
          local={
            state.local === node &&
            !state.phoneId &&
            typeof window !== "undefined" &&
            isTauri() &&
            !document.documentElement.hasAttribute("data-mobile-app")
          }
          actions={actions}
        />
      ) : (
        <Driver status={status} computer={computer} actions={actions} />
      )}
      {status.error && (
        <p className="ui-hint" role="alert">
          {t(`error.${status.error}`)}
        </p>
      )}
      <section className="grid min-w-0 gap-3">
        <h3 className="ui-heading">{t("share")}</h3>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <Label className="grid min-w-0 gap-1.5 font-medium">
            {t("chat")}
            <SelectField
              aria-label={t("chat")}
              className={fieldClass}
              value={chatId ?? null}
              disabled={!!busy || !rows.length}
              placeholder={t("selectChat")}
              items={rows.map(({ item }) => ({
                value: item.id,
                label: rows.some(
                  (r) => r.item.id !== item.id && r.item.title === item.title,
                )
                  ? `${item.title} · ${item.id}`
                  : item.title,
              }))}
              onValueChange={(id) => {
                setChoice(id);
                setPicked(undefined);
                setAllowed([]);
              }}
            />
          </Label>
          <Label className="grid min-w-0 gap-1.5 font-medium">
            {t("provider")}
            <SelectField
              aria-label={t("provider")}
              className={fieldClass}
              disabled={!!busy || !providers.length}
              value={provider?.id ?? null}
              placeholder={t("chooseProvider")}
              items={providers.map((p) => ({
                value: p.id,
                label: providerName(providers, p.id),
              }))}
              onValueChange={(id) => {
                setPicked(id);
                setAllowed([]);
              }}
            />
          </Label>
        </div>
        {!rows.length && <p className="ui-hint">{t("noChat")}</p>}
        {catalog.failed && (
          <div className="grid gap-1">
            <p className="ui-hint" role="alert">
              {t("routeFailed")}
            </p>
            <Button
              className="min-h-10 justify-self-start"
              variant="outline"
              onClick={catalog.retry}
            >
              {t("retry")}
            </Button>
          </div>
        )}
        {limited && (
          <p className="ui-hint" role="status">
            {t("oldCodex")}
          </p>
        )}
        {(!rows.length || limited) && (
          <Button
            className="min-h-10 justify-self-start"
            variant="outline"
            disabled={!!busy}
            onClick={() =>
              void run("new-chat", {}, (result) => {
                if (!isObject(result) || typeof result.id !== "string")
                  throw Error("failed");
                setChoice(result.id);
                setWindows(undefined);
                setTarget(undefined);
                setAllowed([]);
              })
            }
          >
            {t("newChat")}
          </Button>
        )}
        {active && (
          <p className="ui-hint" role="status">
            {t("activeTurn")}
          </p>
        )}
        {!providers.length && <p className="ui-hint">{t("noProvider")}</p>}
        {provider && !supported(provider) && (
          <p className="ui-hint" role="status">
            {t("unsupportedRoute")}
          </p>
        )}
        {provider?.kind === "acp" && provider.bridge && (
          <p className="ui-hint">{t("acp")}</p>
        )}
        {!tab && (
          <div className="grid gap-2">
            <Label className="flex min-w-0 flex-wrap items-center justify-between gap-2 font-medium">
              {t("route")}
              <SelectField<Route>
                aria-label={t("route")}
                value={route}
                className="h-10 w-full sm:h-9 sm:w-auto"
                disabled={!!busy}
                items={[
                  { value: "auto", label: t("auto") },
                  { value: "driver", label: t("force") },
                  { value: "off", label: t("off") },
                ]}
                onValueChange={(value) => {
                  setRoute(value);
                  setAllowed([]);
                }}
              />
            </Label>
            <p className="ui-hint">
              {t(
                route === "auto"
                  ? "autoHint"
                  : route === "off"
                    ? "offHint"
                    : "driverRoute",
              )}
            </p>
          </div>
        )}
      </section>
      {!tab && driverReady && enabled && (
        <section className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="ui-heading">{t("window")}</h3>
            <Button
              className="min-h-10 sm:min-h-9"
              variant="outline"
              disabled={!!busy}
              onClick={() => {
                setTarget(undefined);
                setWindows(undefined);
                setAllowed([]);
                void run("windows", {}, (v) => setWindows(readWindows(v)));
              }}
            >
              {busy === "windows" ? (
                <LoaderCircle
                  className="motion-safe:animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <AppWindow aria-hidden="true" />
              )}
              {t("show")}
            </Button>
          </div>
          {!!windows?.length && (
            <SelectField
              aria-label={t("chooseWindow")}
              className={fieldClass}
              disabled={!!busy}
              value={target ?? null}
              onValueChange={(id) => {
                setTarget(id);
                setAllowed([]);
              }}
              items={windows}
            />
          )}
          <p className="ui-hint">
            {t(windows?.length === 0 ? "empty" : "windowHint")}
          </p>
        </section>
      )}
      {enabled && (tab || driverReady) && (
        <fieldset className="grid min-w-0 gap-2" disabled={!!busy}>
          <legend className="ui-heading mb-1">{t("tools")}</legend>
          <p className="ui-hint">{t("toolsHint")}</p>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            {tools.map((tool) => (
              <Label
                key={tool}
                className="flex min-h-11 cursor-pointer items-center gap-2.5"
              >
                <Checkbox
                  checked={allowed.includes(tool)}
                  aria-label={t(`tool.${tool}`)}
                  onCheckedChange={(checked) =>
                    setAllowed((list) =>
                      checked
                        ? [...list, tool]
                        : list.filter((v) => v !== tool),
                    )
                  }
                />
                {t(`tool.${tool}`)}
              </Label>
            ))}
          </div>
          {needsRead && (
            <p className="ui-hint" role="status">
              {t(tab ? "needsTabRead" : "needsRead")}
            </p>
          )}
          <div className="flex items-start gap-2">
            <ShieldCheck
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <p className="ui-hint">{t("consent")}</p>
          </div>
          <Button
            className="mt-2 min-h-10 max-w-full justify-self-start whitespace-normal"
            disabled={!canConnect || !!busy}
            onClick={connect}
          >
            {t(tab ? "pair" : "connect")}
          </Button>
        </fieldset>
      )}
      {error && (
        <div role="alert" className="ui-row">
          <p className="ui-hint">{t(error)}</p>
          <Button
            variant="outline"
            disabled={!!pending}
            onClick={() => void run("status")}
          >
            {t("refresh")}
          </Button>
        </div>
      )}
    </>
  );
}

function Settings(context: PluginContext) {
  const { t } = useTranslation(plugin);
  const { state } = context;
  const { selected } = useWorkbench();
  const computer = useComputers();
  const nodes = Object.keys(state.nodes);
  const initial =
    (selected && state.nodes[selected.nodeId] && selected.nodeId) ??
    state.local ??
    nodes.find((id) => state.nodes[id].online) ??
    nodes[0];
  const selection = (node: string) => ({ node, key: ownerKey(state, node) });
  const [choice, choose] = useState(() => selection(initial));
  const node =
    state.nodes[choice.node] && choice.key === ownerKey(state, choice.node)
      ? choice.node
      : initial;
  const status = useStatus(state, node);
  if (!nodes.length)
    return (
      <p role="status" className="ui-empty">
        {t("noComputer")}
      </p>
    );
  return (
    <>
      <div className="grid min-w-0 gap-3 md:-mt-3">
        <p className="ui-hint">{t("intro")}</p>
        <Label className="flex min-w-0 flex-wrap items-center justify-between gap-2 font-medium">
          {t("computer")}
          <SelectField
            aria-label={t("computer")}
            className="h-10 w-full sm:h-9 sm:w-auto"
            value={node}
            onValueChange={(id) => choose(selection(id))}
            items={nodes.map((id) => {
              const { Icon, fullName } = computer(id);
              return {
                value: id,
                label: state.nodes[id].online
                  ? fullName
                  : `${fullName} · ${t("offline")}`,
                icon: <Icon aria-hidden="true" />,
              };
            })}
          />
        </Label>
      </div>
      {!state.nodes[node]?.online ? (
        <p className="ui-empty" role="status">
          {t("offlineHint", { computer: computer(node).fullName })}
        </p>
      ) : !status ? (
        <p className="ui-empty" role="status">
          {t("update")}
        </p>
      ) : (
        <Machine key={status.identity} {...context} status={status} />
      )}
    </>
  );
}

function Widget({ state, dispatch }: PluginContext) {
  const { nodeId, id } = useChatComposer();
  const status = useStatus(state, nodeId);
  const session = status?.session;
  const computer = useComputers()(nodeId);
  if (!status || !session || session.chatId !== id) return null;
  return (
    <Access
      key={reviewKey(status.identity, session)}
      status={status}
      session={session}
      computer={computer.fullName}
      provider={providerName(readProviders(state, nodeId), session.provider)}
      dispatch={dispatch}
    />
  );
}

export default {
  id: plugin,
  optional: true,
  slot: "chats.widgets",
  Component: Widget,
  settings: [
    {
      id: "access",
      title: { ru: ru.title, en: en.title },
      icon: <Monitor aria-hidden="true" />,
      Component: Settings,
    },
  ],
} satisfies Plugin;
