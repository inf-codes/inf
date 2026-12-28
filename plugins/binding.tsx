import {
  type AppState,
  type BindingProps,
  isObject,
  type Json,
  type StateSource,
} from "@inf.codes/plugin-sdk";
import { useContext, useMemo, useSyncExternalStore } from "react";
import { ComposerContext, SavedReply } from "./chats/model";
import { publishedScope } from "./groups";
import { readTurnValue } from "./providers/model";
import { useChatVisible } from "./workbench/context";

type Same = (a: AppState, b: AppState) => boolean;

// Keep only the last accepted snapshot. A new selector or a subscription
// restored on reveal reads the latest state before rendering.
function snapshot(read: () => AppState, same: Same) {
  let seen: AppState;
  let accepted: AppState;
  return () => {
    const next = read();
    if (next !== seen) {
      if (!seen || !same(seen, next)) accepted = next;
      seen = next;
    }
    return accepted;
  };
}

function sameFields(
  a: Json | undefined,
  b: Json | undefined,
  equal: (key: string, a: Json, b: Json) => boolean,
) {
  if (a === b) return true;
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        (a[key] === b[key] || equal(key, a[key], b[key])),
    )
  );
}

function sameTurn(a: Json | undefined, b: Json | undefined, skipUsage = false) {
  if (a === b) return true;
  if (!isObject(a) || !isObject(b)) return false;
  const unchanged = (key: string) =>
    key === "text" ||
    key === "thinking" ||
    key === "textStart" ||
    (skipUsage && key === "usage") ||
    a[key] === b[key];
  return Object.keys(a).every(unchanged) && Object.keys(b).every(unchanged);
}

function sameProvider(key: string, a: Json, b: Json) {
  return (
    key === "providers" &&
    sameFields(
      a,
      b,
      (name, first, second) =>
        name === "turns" &&
        sameFields(first, second, (_, a, b) => sameTurn(a, b)),
    )
  );
}

// A single comparison per bridge update, shared by every non-streaming slot.
// Only the answer buffers can change without waking the rest of the UI.
// Status, tools, grants, questions, context meters and all other data stay live.
function sameControls(a: AppState, b: AppState) {
  if (
    a.catalog !== b.catalog ||
    a.phoneId !== b.phoneId ||
    a.canPairPhone !== b.canPairPhone ||
    a.devices !== b.devices
  )
    return false;
  // The host also invalidates the catalog on node, local ID or online changes.
  return Object.keys(a.nodes).every((id) => {
    const left = a.nodes[id].snapshot?.plugins;
    const right = b.nodes[id].snapshot?.plugins;
    return (
      left === right ||
      (!!left && !!right && sameFields(left, right, sameProvider))
    );
  });
}

function shared(
  same: Same,
  base = (source: StateSource) => source.getSnapshot,
) {
  const cache = new WeakMap<StateSource, () => AppState>();
  return (source: StateSource) => {
    let read = cache.get(source);
    if (!read) {
      read = snapshot(base(source), same);
      cache.set(source, read);
    }
    return read;
  };
}

export const controlSnapshot = shared(sameControls);

// The catalog changes with the topology, including the local ID and online
// flags. Within that topology some slots need only their own plugin data.
function watch(...plugins: string[]) {
  return shared(
    (a, b) =>
      // Project and terminal panels are keyed by the device group, which
      // can change independently of their own data on a shared bridge.
      sameGroups(a, b) &&
      a.canPairPhone === b.canPairPhone &&
      a.devices === b.devices &&
      Object.keys(a.nodes).every((id) =>
        plugins.every(
          (name) =>
            a.nodes[id].snapshot?.plugins[name] ===
            b.nodes[id].snapshot?.plugins[name],
        ),
      ),
    controlSnapshot,
  );
}

function providers(state: AppState, node: string) {
  const data = state.nodes[node]?.snapshot?.plugins.providers;
  return isObject(data) ? data : undefined;
}

const providerItems = shared(
  (a, b) =>
    a.catalog === b.catalog &&
    a.phoneId === b.phoneId &&
    Object.keys(a.nodes).every(
      (node) =>
        providers(a, node)?.items === providers(b, node)?.items &&
        sameScope(a, b, node),
    ),
  controlSnapshot,
);

// Older chat owners may depend on the scope published by a peer.
function sameScope(a: AppState, b: AppState, node: string) {
  const left = a.nodes[node].snapshot?.plugins.settings;
  const right = b.nodes[node].snapshot?.plugins.settings;
  return left === right || publishedScope(left) === publishedScope(right);
}

function sameGroups(a: AppState, b: AppState) {
  return (
    a.catalog === b.catalog &&
    a.phoneId === b.phoneId &&
    Object.keys(a.nodes).every((node) => sameScope(a, b, node))
  );
}

export const groupSnapshot = shared(sameGroups, controlSnapshot);

function summaryTurn(_: string, a: Json, b: Json) {
  if (!isObject(a) || !isObject(b)) return false;
  // Legacy hosts infer the last launch from status, usage and activity.
  return (
    a.id === b.id &&
    a.provider === b.provider &&
    a.status === b.status &&
    a.queue === b.queue &&
    a.question === b.question &&
    a.permissions === b.permissions &&
    a.subagents === b.subagents &&
    a.lastRunProvider === b.lastRunProvider &&
    (a.lastRunProvider !== undefined ||
      readTurnValue(a)?.lastRunProvider === readTurnValue(b)?.lastRunProvider)
  );
}

// The sidebar and pending questions span all chats, but never render a
// running command's output, input context meter or token totals.
export const summarySnapshot = shared(
  (a, b) =>
    a.catalog === b.catalog &&
    a.phoneId === b.phoneId &&
    Object.keys(a.nodes).every((node) => {
      const left = a.nodes[node].snapshot?.plugins;
      const right = b.nodes[node].snapshot?.plugins;
      if (left === right) return true;
      const first = providers(a, node);
      const second = providers(b, node);
      return (
        sameScope(a, b, node) &&
        left?.chats === right?.chats &&
        left?.projects === right?.projects &&
        left?.worktrees === right?.worktrees &&
        left?.plugins === right?.plugins &&
        left?.["push-notifications"] === right?.["push-notifications"] &&
        first?.items === second?.items &&
        sameFields(first?.turns, second?.turns, summaryTurn)
      );
    }),
  controlSnapshot,
);

export const deviceSnapshot = watch("devices", "window");
const deviceDetails = watch("devices", "window", "node");
const shell = shared((a, b) => a.catalog === b.catalog);
const themes = watch("settings");
const editor = watch("chats", "settings");
const terminal = watch("terminal", "projects");
const projects = watch("projects");
const browser = watch("browser");
const notifications = watch(
  "push-notifications",
  "chats",
  "window",
  "settings",
);
const voice = watch("voice");
const secrets = watch("secrets");
const infControl = watch("inf-control", "chats", "projects", "plugins");
const worktrees = watch("worktrees", "chats", "projects", "plugins");
const predictionSettings = shared(
  (a, b) =>
    sameGroups(a, b) &&
    Object.keys(a.nodes).every(
      (node) =>
        providers(a, node)?.items === providers(b, node)?.items &&
        a.nodes[node].snapshot?.plugins["composer-predictions"] ===
          b.nodes[node].snapshot?.plugins["composer-predictions"],
    ),
  controlSnapshot,
);

function reader(id: string, slot?: string) {
  if (id === "workbench" && slot === "root") return shell;
  if (id === "inf-control") return infControl;
  if (id === "worktrees") return worktrees;
  if (id === "computer-use" && !slot) return accessSettingsSnapshot;
  if (id === "composer-predictions" && !slot) return predictionSettings;
  if (id === "automations")
    return slot === "page.automations" ||
      slot === "workbench.tools" ||
      slot === "chat-renderer.blocks"
      ? automationSnapshot
      : shell;
  // Formula and visualization renderers read message contexts. Binding each
  // open block to usage updates would wake a hidden or unrelated transcript.
  if (
    (id === "latex" && slot === "chat-renderer.text") ||
    (id === "inline-vis" && slot === "chat-renderer.blocks")
  )
    return shell;
  if (id === "latex" && slot === "chats.widgets") return groupSnapshot;
  if (id === "plugins") return shell;
  if (id === "devices") return deviceDetails;
  if (id === "browser" && slot === "workbench.tools") return shell;
  if (
    id === "push-notifications" &&
    (slot === "overlay" || slot === "workbench.tools")
  )
    return notifications;
  if (id === "voice" && slot === "chat-composer.voice") return voice;
  if (id === "secrets" && slot === "chats.widgets") return secrets;
  if (id === "provider-limits" || (id === "providers" && !slot))
    return providerItems;
  if (
    (id === "chat-list" && slot === "primarySidebar") ||
    (id === "ask-user-question" && slot === "chats.widgets") ||
    (id === "chats" &&
      (slot === "editor.toolbar" || slot === "workbench.tools"))
  )
    return summarySnapshot;
  if (id === "settings") {
    if (slot === "chat-renderer.blocks") return themes;
    if (
      slot === "activityBar.footer" ||
      slot === "page.settings" ||
      slot === "title.settings"
    )
      return shell;
  }
  if (id === "chats" && slot === "editor.content") return editor;
  if (id === "terminal" && slot === "workbench.bottom") return terminal;
  if (id === "projects" && slot === "chat-composer.project") return projects;
  if (id === "browser" && slot === "workbench.right") return browser;
  return controlSnapshot;
}

// Only fields used by readChoice, mode and the permission selector change
// the delivery contract. In particular a command log must not rebind it.
const deliveryFields = [
  "id",
  "status",
  "provider",
  "model",
  "modelName",
  "effort",
  "serviceTier",
  "promptMode",
  "permissionMode",
  "sessionOptions",
];

function sameDelivery(a: Json, b: Json) {
  return (
    isObject(a) &&
    isObject(b) &&
    deliveryFields.every((key) => a[key] === b[key])
  );
}

// Both pickers list chats across computers. Keep the owner, model and status
// current without rebuilding the choices for every token or usage sample.
function chatPickerSnapshot(plugin: "automations" | "computer-use") {
  return shared(
    (a, b) =>
      sameGroups(a, b) &&
      Object.keys(a.nodes).every((node) => {
        const left = a.nodes[node].snapshot?.plugins;
        const right = b.nodes[node].snapshot?.plugins;
        if (left === right) return true;
        const first = providers(a, node);
        const second = providers(b, node);
        return (
          left?.[plugin] === right?.[plugin] &&
          left?.chats === right?.chats &&
          (plugin !== "automations" || left?.projects === right?.projects) &&
          first?.items === second?.items &&
          sameFields(first?.turns, second?.turns, (_, a, b) =>
            sameDelivery(a, b),
          )
        );
      }),
    controlSnapshot,
  );
}

export const automationSnapshot = chatPickerSnapshot("automations");
export const accessSettingsSnapshot = chatPickerSnapshot("computer-use");

// The review card reads the session and provider labels on its own computer.
// The selected chat and its node come from ComposerContext.
export function accessSnapshot(source: StateSource, node: string) {
  return snapshot(
    controlSnapshot(source),
    (a, b) =>
      sameGroups(a, b) &&
      a.nodes[node]?.snapshot?.plugins["computer-use"] ===
        b.nodes[node]?.snapshot?.plugins["computer-use"] &&
      providers(a, node)?.items === providers(b, node)?.items,
  );
}

// Runtime and editor slots are scoped to one owner and conversation.
// The answer footer gets its usage totals from LiveReply.
export function activeSnapshot(
  source: StateSource,
  node: string,
  chat?: string,
  delivery = false,
  fields?: readonly string[],
) {
  const current = (data?: Record<string, Json>) =>
    chat && isObject(data?.turns) ? data.turns[chat] : undefined;
  return snapshot(controlSnapshot(source), (a, b) => {
    if (!sameGroups(a, b)) return false;
    if (
      fields?.some(
        (key) =>
          a.nodes[node]?.snapshot?.plugins[key] !==
          b.nodes[node]?.snapshot?.plugins[key],
      )
    )
      return false;
    const left = providers(a, node);
    const right = providers(b, node);
    if (left === right) return true;
    if (left?.items !== right?.items) return false;
    const first = current(left);
    const second = current(right);
    if (first === second) return true;
    if (first === undefined || second === undefined) return false;
    return delivery
      ? sameDelivery(first, second)
      : sameTurn(first, second, true);
  });
}

const predictionFields = [
  "composer-predictions",
  "concurrency-limit",
  "secrets",
  "computer-use",
];

function PredictionSlot(props: BindingProps) {
  // Detach completely while a page, drawer or expanded browser covers the chat.
  return useChatVisible() ? <ActiveControls {...props} /> : null;
}

function ActiveControls({ source, Component, dispatch, id }: BindingProps) {
  const scope = useContext(ComposerContext);
  const node = scope?.nodeId;
  const chat = scope?.id;
  const read = useMemo(() => {
    if (!node) return controlSnapshot(source);
    if (id === "computer-use") return accessSnapshot(source, node);
    if (id === "composer-predictions")
      return activeSnapshot(source, node, chat, false, predictionFields);
    return activeSnapshot(source, node, chat, id === "providers");
  }, [source, node, chat, id]);
  const state = useSyncExternalStore(source.subscribe, read, read);
  return <Component id={id} state={state} dispatch={dispatch} />;
}

// Saved responses only need their own turn and provider labels. A background
// chat with the same local ID on another node cannot invalidate either one.
export function replySnapshot(
  source: StateSource,
  node?: string,
  chat?: string,
  turn?: string,
) {
  const current = (data: Record<string, Json>) => {
    const value = chat && isObject(data.turns) && data.turns[chat];
    return value && isObject(value) && (!turn || turn === value.id)
      ? value
      : undefined;
  };
  return snapshot(source.getSnapshot, (a, b) => {
    const left = node && providers(a, node);
    const right = node && providers(b, node);
    return (
      left === right ||
      (isObject(left) &&
        isObject(right) &&
        left.items === right.items &&
        current(left) === current(right))
    );
  });
}

function LiveReply({ source, Component, dispatch, id }: BindingProps) {
  const scope = useContext(ComposerContext);
  const saved = useContext(SavedReply);
  const visible = useChatVisible();
  const node = scope?.nodeId;
  const chat = scope?.id;
  const turn = saved?.turnId;
  const read = useMemo(
    () => replySnapshot(source, node, chat, turn),
    [source, node, chat, turn],
  );
  const getSnapshot = useMemo(() => {
    if (visible) return read;
    const paused = read();
    return () => paused;
  }, [read, visible]);
  const state = useSyncExternalStore(
    visible ? source.subscribe : detached,
    getSnapshot,
    getSnapshot,
  );
  // Changing visibility detaches or restores the subscription. It doesn't
  // require formatting an unchanged response again.
  return useMemo(
    () => <Component id={id} state={state} dispatch={dispatch} />,
    [Component, id, state, dispatch],
  );
}

function detached() {
  return () => {};
}

function Controls({
  source,
  Component,
  dispatch,
  id,
  page,
  slot,
}: BindingProps) {
  const read = reader(id, slot)(source);
  const state = useSyncExternalStore(source.subscribe, read, read);
  return <Component id={id} page={page} state={state} dispatch={dispatch} />;
}

export function BuiltinBinding(props: BindingProps) {
  if (
    props.id === "composer-predictions" &&
    props.slot === "chat-composer.actions"
  )
    return <PredictionSlot {...props} />;
  if (
    props.id === "chat-renderer" &&
    (props.slot === "chat-renderer.timeline" ||
      props.slot === "chat-renderer.response")
  )
    return <LiveReply {...props} />;
  if (
    (props.id === "computer-use" && props.slot === "chats.widgets") ||
    (props.id === "providers" && props.slot === "chats.runtime") ||
    (props.id === "chat-composer" && props.slot) ||
    (props.id === "chat-renderer" &&
      (props.slot === "chats.renderer" || props.slot === "chats.widgets"))
  )
    return <ActiveControls {...props} />;
  return <Controls {...props} />;
}
