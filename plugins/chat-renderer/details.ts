import { type Dispatch, useChatService } from "@inf.codes/plugin-sdk";
import type { TurnDetails } from "@inf.codes/plugin-sdk/chat";
import { useEffect, useRef, useState } from "react";
export function useTurnDetails(
  dispatch: Dispatch,
  nodeId: string,
  id: string | undefined,
  turnId: string | undefined,
  online: boolean,
  immediate = false,
) {
  const service = useChatService();
  const ref = useRef<HTMLDivElement>(null);
  const [record, setRecord] = useState<{
    dispatch: Dispatch;
    service: typeof service;
    key: string;
    value: TurnDetails;
  }>();
  const key = JSON.stringify([nodeId, id, turnId]);
  const details =
    record?.dispatch === dispatch &&
    record.service === service &&
    record.key === key
      ? record.value
      : undefined;
  useEffect(() => {
    if (!service || !id || !turnId || !online || details) return;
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
  }, [service, dispatch, nodeId, id, turnId, online, immediate, details, key]);
  return { ref, details };
}
