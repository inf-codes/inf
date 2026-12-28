import { type Dispatch, useChatService } from "@inf.codes/plugin-sdk";
import {
  active,
  type Turn,
  type TurnDetails,
} from "@inf.codes/plugin-sdk/chat";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// The provider deduplicates journal reads by dispatch, node, chat and turn.
// A bridge can outlive its device group. Share one reader across the timeline,
// composer and child view, but retire its archive cache when the group changes.
interface Journal {
  scope: string;
  read: Dispatch;
  users: number;
}

const readers = new WeakMap<Dispatch, Journal>();

export function journalReader(dispatch: Dispatch, scope: string) {
  const current = readers.get(dispatch);
  if (current?.scope === scope) return current;
  const read: Dispatch = async (target, action) => {
    // The provider may still have queued work or a response in flight.
    if (readers.get(dispatch)?.read !== read) return null;
    const result = await dispatch(target, action);
    return readers.get(dispatch)?.read === read ? result : null;
  };
  const reader = { scope, read, users: 0 };
  readers.set(dispatch, reader);
  return reader;
}

export function useJournalReader(dispatch: Dispatch, scope: string) {
  const [reader, setReader] = useState(() => readers.get(dispatch));
  // Hidden Activities and abandoned renders must never invalidate the
  // visible group's reader. Bind only on commit, before any passive reads.
  useLayoutEffect(() => {
    const active = journalReader(dispatch, scope);
    active.users++;
    setReader(active);
    return () => {
      active.users--;
      if (!active.users && readers.get(dispatch) === active)
        readers.delete(dispatch);
    };
  }, [dispatch, scope]);
  return reader?.scope === scope && readers.get(dispatch) === reader
    ? reader.read
    : undefined;
}

export function useTurnDetails(
  dispatch: Dispatch | undefined,
  nodeId: string,
  id: string | undefined,
  turnId: string | undefined,
  online: boolean,
  current?: Turn,
  saved = false,
) {
  const service = useChatService();
  const busy = active(current);
  const immediate = !!current;
  const ref = useRef<HTMLDivElement>(null);
  const [record, setRecord] = useState<{
    dispatch: Dispatch;
    service: typeof service;
    key: string;
    value: TurnDetails;
  }>();
  const key = JSON.stringify([nodeId, id, turnId]);
  const details =
    dispatch &&
    !busy &&
    record?.dispatch === dispatch &&
    record.service === service &&
    record.key === key
      ? record.value
      : undefined;
  // The terminal snapshot clears the live buffers. messages and details
  // arrive independently, so keep the last displayed content until both
  // halves are available. Never use an old permission or status.
  const live = useRef<{
    dispatch: Dispatch;
    service: typeof service;
    key: string;
    value: Pick<
      Turn,
      | "text"
      | "textStart"
      | "thinking"
      | "tools"
      | "activities"
      | "subagents"
      | "runningCommands"
    >;
  }>(null);
  useLayoutEffect(() => {
    if (dispatch && busy && current) {
      const {
        text,
        textStart,
        thinking,
        tools,
        activities,
        subagents,
        runningCommands,
      } = current;
      live.current = {
        dispatch,
        service,
        key,
        value: {
          text,
          textStart,
          thinking,
          tools,
          activities,
          subagents,
          runningCommands,
        },
      };
    } else if (details && (saved || !live.current?.value.text)) {
      live.current = null;
    }
  }, [busy, current, details, dispatch, key, saved, service]);
  const preview =
    dispatch &&
    !busy &&
    current?.error !== "storage_failed" &&
    live.current?.dispatch === dispatch &&
    live.current.service === service &&
    live.current.key === key
      ? live.current.value
      : undefined;
  useEffect(() => {
    if (!dispatch || !service || !id || !turnId || !online || busy || details)
      return;
    let cancelled = false;
    const load = () => {
      if (cancelled) return;
      void service.details(dispatch, nodeId, id, turnId).then((value) => {
        if (!cancelled && value) setRecord({ dispatch, service, key, value });
      });
    };
    const observer =
      !immediate && ref.current && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries, instance) => {
              if (!entries.some((entry) => entry.isIntersecting)) return;
              instance.disconnect();
              load();
            },
            { rootMargin: "200px" },
          )
        : undefined;
    if (observer && ref.current) observer.observe(ref.current);
    else queueMicrotask(load);
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [
    service,
    dispatch,
    nodeId,
    id,
    turnId,
    online,
    busy,
    immediate,
    details,
    key,
  ]);
  return { ref, details, preview };
}
