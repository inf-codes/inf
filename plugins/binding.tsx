import {
  type AppState,
  type BindingProps,
  isObject,
  type Json,
  type StateSource,
} from "@inf.codes/plugin-sdk";
import { useContext, useMemo, useSyncExternalStore } from "react";
import { ComposerContext, SavedReply } from "./chats/model";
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

function sameTurn(_: string, a: Json, b: Json) {
  if (!isObject(a) || !isObject(b)) return false;
  const buffer = (key: string) =>
    key === "text" || key === "thinking" || key === "textStart";
  return (
    Object.keys(a).every((key) => buffer(key) || a[key] === b[key]) &&
    Object.keys(b).every((key) => buffer(key) || Object.hasOwn(a, key))
  );
}

function sameProvider(key: string, a: Json, b: Json) {
  return (
    key === "providers" &&
    sameFields(
      a,
      b,
      (name, first, second) =>
        name === "turns" && sameFields(first, second, sameTurn),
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

function shared(same: Same) {
  const cache = new WeakMap<StateSource, () => AppState>();
  return (source: StateSource) => {
    let read = cache.get(source);
    if (!read) {
      read = snapshot(source.getSnapshot, same);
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
      a.catalog === b.catalog &&
      Object.keys(a.nodes).every((id) =>
        plugins.every(
          (name) =>
            a.nodes[id].snapshot?.plugins[name] ===
            b.nodes[id].snapshot?.plugins[name],
        ),
      ),
  );
}

export const deviceSnapshot = watch("devices", "window");
const shell = shared((a, b) => a.catalog === b.catalog);
const themes = watch("settings");
const editor = watch("chats", "settings");
const terminal = watch("terminal", "projects");
const projects = watch("projects");
const browser = watch("browser");

function reader(id: string, slot?: string) {
  if (id === "workbench" && slot === "root") return shell;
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

// Saved responses only need their own turn and provider labels. A background
// chat with the same local ID on another node cannot invalidate either one.
export function replySnapshot(
  source: StateSource,
  node?: string,
  chat?: string,
  turn?: string,
) {
  const providers = (state: AppState) =>
    node && state.nodes[node]?.snapshot?.plugins.providers;
  const current = (data: Record<string, Json>) => {
    const value = chat && isObject(data.turns) && data.turns[chat];
    return value && isObject(value) && (!turn || turn === value.id)
      ? value
      : undefined;
  };
  return snapshot(source.getSnapshot, (a, b) => {
    const left = providers(a);
    const right = providers(b);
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
    props.id === "chat-renderer" &&
    (props.slot === "chat-renderer.timeline" ||
      props.slot === "chat-renderer.response")
  )
    return <LiveReply {...props} />;
  return <Controls {...props} />;
}
