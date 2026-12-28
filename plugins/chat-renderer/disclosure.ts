import {
  type Dispatch,
  type NetworkView,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
import {
  type ComponentProps,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { groupKeys } from "../groups";
import { useJournalReader } from "./details";

export interface ChatView {
  dispatch: Dispatch;
  readJournal: Dispatch | undefined;
  connection?: object;
  journalScope?: string;
  key: string;
}

export const ChatView = createContext<ChatView | undefined>(undefined);
type ChildStep = readonly [turn: string, agent: string, step: number];
export const ReplyIdentity = createContext<
  string | number | ChildStep | undefined
>(undefined);

export function chatIdentity(
  state: NetworkView | undefined,
  nodeId: string,
  chatId: string | undefined,
) {
  const group = state && groupKeys(state)(nodeId);
  const device = [group, state?.local, state?.phoneId];
  return {
    scope: JSON.stringify(device),
    key: JSON.stringify([...device, nodeId, chatId]),
  };
}

export function useChatView(
  { state, dispatch }: PluginContext,
  nodeId: string,
  chatId: string | undefined,
) {
  const { scope, key } = chatIdentity(state, nodeId, chatId);
  const owner = useNetworkSource()?.connection?.(nodeId);
  const connection = owner ?? state.catalog;
  const journalScope = owner
    ? JSON.stringify([scope, owner.generation])
    : scope;
  const readJournal = useJournalReader(dispatch, journalScope);
  return useMemo(
    () =>
      chatId
        ? { dispatch, key, readJournal, connection, journalScope }
        : undefined,
    [dispatch, key, readJournal, chatId, connection, journalScope],
  );
}

// Only explicit gestures enter the cache. Neither the browser's persistent
// storage nor the owning node needs to know about a disclosure.
const choices = new WeakMap<Dispatch, Map<string, boolean>>();

function remember(cache: Map<string, boolean>, key: string, open: boolean) {
  if (key.length > 2048) return;
  cache.delete(key);
  cache.set(key, open);
  if (cache.size > 1024) cache.delete(cache.keys().next().value as string);
}

type Options = { view?: ChatView; turnId?: string; defaultOpen?: boolean };

export function useDisclosure(
  part: string | string[] | undefined,
  options?: Options,
) {
  const chat = useContext(ChatView);
  const identity = useContext(ReplyIdentity);
  const view = options?.view ?? chat;
  const replyId = options?.turnId ?? identity;
  const dispatch =
    part !== undefined && replyId !== undefined ? view?.dispatch : undefined;
  const cache = dispatch && choices.get(dispatch);
  const prefix = JSON.stringify([view?.key, replyId]);
  // An array is a run of invocations. Its first visible member can change
  // as the live window grows or the full journal supplies earlier calls.
  const run = `${prefix}run:`;
  const grouped = Array.isArray(part) && part.length > 1;
  const member = Array.isArray(part) ? part[0] : part;
  const key = grouped
    ? run + ((cache && part.find((id) => cache.has(run + id))) ?? part.at(-1))
    : prefix + (member ?? "");
  // A standalone call can gain a detailed result or grow into a group.
  // Toggling a child inside a group must never toggle its parent.
  const standalone =
    Array.isArray(part) && part.length === 1 ? run + part[0] : undefined;
  const [local, setLocal] = useState<{
    dispatch?: Dispatch;
    key: string;
    open: boolean;
  }>();
  const open =
    cache?.get(key) ??
    (local?.key === key && local.dispatch === dispatch
      ? local.open
      : undefined);

  const onOpenChange = useCallback(
    (open: boolean) => {
      // Record before navigation can unmount this row. Only this component
      // needs a React update, even if a different choice is evicted.
      if (dispatch) {
        const cache = choices.get(dispatch) ?? new Map<string, boolean>();
        if (standalone) remember(cache, standalone, open);
        remember(cache, key, open);
        choices.set(dispatch, cache);
      }
      setLocal({ dispatch, key, open });
    },
    [dispatch, key, standalone],
  );
  // A recycled row with no preference must use its own default.
  return { open: open ?? options?.defaultOpen ?? false, onOpenChange };
}

export function useDetails(part: string, options: Options) {
  const { open, onOpenChange } = useDisclosure(part, options);
  // Keyboard activation also clicks the native summary. Waiting for the
  // asynchronous toggle event can lose the gesture on immediate navigation.
  const summary: ComponentProps<"summary"> = {
    "aria-expanded": open,
    onClick(event) {
      event.preventDefault();
      onOpenChange(!open);
    },
  };
  return { open, summary };
}
