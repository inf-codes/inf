// Runs in the plugin's worker, never in a window. React keeps hooks, event
// handlers and component state here. Only a JSON description crosses the port.
import { createContext, type ReactNode, version } from "react";
import Reconciler from "react-reconciler";
import {
  ConcurrentRoot,
  DefaultEventPriority,
  NoEventPriority,
} from "react-reconciler/constants";

type Props = Record<string, unknown>;
interface Children {
  children: Child[];
}
interface ElementNode extends Children {
  id: number;
  tag: string;
  props: Props;
  hidden?: boolean;
}
interface TextNode {
  text: string;
  hidden?: boolean;
}
type Child = ElementNode | TextNode;
interface Root extends Children {
  send(tree: unknown[]): void;
  events: Map<string, (event: unknown) => void>;
}

function serialize(root: Root) {
  root.events.clear();
  function visit(node: Child): unknown {
    if (node.hidden) return null;
    if ("text" in node) return node.text;
    const { id, tag, children } = node;
    const props: Props = Object.create(null);
    for (const [key, value] of Object.entries(node.props)) {
      if (key === "children" || key === "ref") continue;
      if (typeof value === "function" && key.startsWith("on")) {
        root.events.set(`${id}:${key}`, (event) => value(event));
        props[key] = true;
      } else if (
        key === "style" ||
        ["boolean", "string", "number"].includes(typeof value)
      ) {
        props[key] = value;
      }
    }
    return { id, tag, props, children: children.map(visit) };
  }
  return root.children.map(visit);
}

function detach(parent: Children, child: Child) {
  const pos = parent.children.indexOf(child);
  if (pos >= 0) parent.children.splice(pos, 1);
}
function insert(parent: Children, child: Child, before?: Child) {
  detach(parent, child);
  const pos = before ? parent.children.indexOf(before) : -1;
  parent.children.splice(pos < 0 ? parent.children.length : pos, 0, child);
}
const noop = () => {};
const never = () => false;
const hide = (child: Child) => {
  child.hidden = true;
};
const show = (child: Child) => {
  child.hidden = false;
};
let next = 0;
let priority: number = NoEventPriority;
const renderer = Reconciler<
  string,
  Props,
  Root,
  ElementNode,
  TextNode,
  never,
  never,
  never,
  never,
  Child,
  object,
  never,
  ReturnType<typeof setTimeout>,
  -1,
  null,
  null,
  never,
  never,
  never,
  never
>({
  rendererVersion: version,
  rendererPackageName: "@inf.codes/ui-runtime",
  isPrimaryRenderer: true,
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  extraDevToolsConfig: null,
  bindToConsole: () => noop,
  getRootHostContext: () => ({}),
  getChildHostContext: (parent) => parent,
  getPublicInstance: (node) => node,
  createInstance: (tag, props) => ({ id: ++next, tag, props, children: [] }),
  createTextInstance: (text) => ({ text }),
  commitTextUpdate: (node, _, text) => {
    node.text = text;
  },
  commitUpdate: (node, _type, _old, props) => {
    node.props = props;
  },
  appendInitialChild: insert,
  appendChild: insert,
  appendChildToContainer: insert,
  removeChild: detach,
  removeChildFromContainer: detach,
  insertBefore: insert,
  insertInContainerBefore: insert,
  hideInstance: hide,
  unhideInstance: show,
  hideTextInstance: hide,
  unhideTextInstance: show,
  clearContainer: (root) => {
    root.children.length = 0;
  },
  prepareForCommit: () => null,
  resetAfterCommit: (root) => root.send(serialize(root)),
  shouldSetTextContent: never,
  finalizeInitialChildren: never,
  scheduleTimeout: (callback, delay) => setTimeout(callback, delay),
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  getInstanceFromNode: () => null,
  getInstanceFromScope: () => null,
  prepareScopeUpdate: noop,
  preparePortalMount: noop,
  beforeActiveInstanceBlur: noop,
  afterActiveInstanceBlur: noop,
  detachDeletedInstance: noop,
  NotPendingTransition: null,
  HostTransitionContext: createContext(null),
  setCurrentUpdatePriority: (value) => {
    priority = value;
  },
  getCurrentUpdatePriority: () => priority,
  resolveUpdatePriority: () => priority || DefaultEventPriority,
  resetFormInstance: noop,
  requestPostPaintCallback: (callback) =>
    setTimeout(() => callback(performance.now()), 0),
  shouldAttemptEagerTransition: never,
  trackSchedulerEvent: noop,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1,
  maySuspendCommit: never,
  maySuspendCommitOnUpdate: never,
  maySuspendCommitInSyncRender: never,
  preloadInstance: () => true,
  startSuspendingCommit: () => null,
  suspendInstance: noop,
  suspendOnActiveViewTransition: noop,
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,
});

export function renderRoot(send: Root["send"], fail: () => void) {
  const tree: Root = { children: [], events: new Map(), send };
  const root = renderer.createContainer(
    tree,
    ConcurrentRoot,
    null,
    false,
    null,
    "",
    fail,
    noop,
    fail,
    noop,
    null,
  );
  return {
    render: (node: ReactNode) => renderer.updateContainer(node, root),
    dispatch(key: string, event: Props) {
      tree.events.get(key)?.({
        ...event,
        currentTarget: event.target,
        stopPropagation: noop,
        preventDefault: noop,
      });
    },
  };
}
