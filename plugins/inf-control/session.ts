import {
  type Json,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { type GroupSession, useChatComposer } from "../chats/model";
import {
  type Address,
  failure,
  header,
  type Owner,
  owner,
  plugin,
} from "./model";

type Method =
  "graph" | "inbox" | "review" | "confirm" | "decline" | "stop" | "configure";
export type Channel = {
  address: Address;
  read: (id: string) => ReturnType<typeof header>;
  invoke: (action: Method, fields: Record<string, Json>) => Promise<Json>;
};

export function useOwner({ state }: PluginContext, nodeId: string) {
  const source = useNetworkSource();
  return owner(state, nodeId, source?.connection?.(nodeId)?.generation);
}

// The component key includes the connection, group, owner, installation,
// policy and chat. Check again at the actual click and after the response.
export function useChannel(
  { dispatch }: PluginContext,
  target: Owner,
  chatId = "",
  session?: GroupSession,
): Channel {
  const source = useNetworkSource();
  const { nodeId, scope, key, supportsUnlimited } = target;
  return useMemo(() => {
    const address = { nodeId, scope, chatId };
    function live() {
      const state = source?.getSnapshot();
      const current =
        state && owner(state, nodeId, source?.connection?.(nodeId)?.generation);
      if (
        !state ||
        !current?.online ||
        current.key !== key ||
        session?.live === false ||
        (chatId && !header(state, nodeId, chatId))
      )
        return;
      return state;
    }
    return {
      address,
      read(id: string) {
        const state = live();
        return state && header(state, nodeId, id);
      },
      async invoke(action, fields) {
        if (!live()) throw Error("stale");
        if (action === "inbox" && supportsUnlimited)
          fields = { ...fields, includeUnlimited: true };
        const response = await dispatch(nodeId, {
          plugin,
          action,
          payload: chatId
            ? { ...fields, ...address }
            : { ...fields, nodeId, scope },
        });
        if (action !== "configure" && !live()) throw Error("stale");
        return response;
      },
    };
  }, [
    source,
    session,
    dispatch,
    nodeId,
    scope,
    key,
    chatId,
    supportsUnlimited,
  ]);
}

export function useChatOwner(context: PluginContext) {
  const { nodeId, id, online, session } = useChatComposer();
  const target = useOwner(context, nodeId);
  if (
    !id ||
    !online ||
    !target?.online ||
    session?.live === false ||
    !header(context.state, nodeId, id)
  )
    return;
  return { target, chatId: id, session, key: JSON.stringify([target.key, id]) };
}

export function useRequest<T>(
  channel: Channel,
  method: "review" | "inbox",
  id: string | number,
  parse: (result: Json, address: Address, id: string) => T,
  revision: unknown,
  settled?: (value: T) => boolean,
) {
  const [response, setResponse] = useState<{
    id: string | number;
    value?: T;
    failed?: boolean;
  }>();
  const [reload, setReload] = useState(0);
  const immutable = useRef<string | number | undefined>(undefined);
  // A refresh only reads state. It never retries a mutation after a lost reply.
  useEffect(() => {
    if (immutable.current === id) return;
    let live = true;
    const input: Record<string, Json> =
      typeof id === "number"
        ? { offset: id }
        : method === "review"
          ? { turnId: id }
          : { taskId: id };
    void channel
      .invoke(method, input)
      .then((result) => {
        if (!live) return;
        const value = parse(result, channel.address, String(id));
        if (settled?.(value)) immutable.current = id;
        setResponse({ id, value });
      })
      .catch(() => {
        if (live) setResponse({ id, failed: true });
      });
    return () => {
      live = false;
    };
  }, [channel, method, id, parse, revision, reload, settled]);
  return {
    ...(response?.id === id ? response : {}),
    refresh: () => setReload((value) => value + 1),
  };
}

export function useMutation() {
  const [status, setStatus] = useState<
    "saving" | "unknown" | "failed" | "done"
  >();
  const pending = useRef(false);
  async function submit(action: () => Promise<boolean>, done?: () => void) {
    if (pending.current) return;
    pending.current = true;
    setStatus("saving");
    try {
      if (!(await action())) throw Error("outcome_unknown");
      setStatus("done");
      done?.();
    } catch (error) {
      setStatus(failure(error));
    }
  }
  function dismiss() {
    if (status === "saving") return;
    pending.current = false;
    setStatus(undefined);
  }
  return { status, submit, dismiss };
}
