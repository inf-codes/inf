import type { Action, Dispatch } from "@inf.codes/plugin-sdk";
import { useRef, useState } from "react";
import { useChatComposer } from "./model";

export function useControl(dispatch: Dispatch) {
  const { nodeId, online } = useChatComposer();
  const [status, setStatus] = useState<
    "idle" | "pending" | "done" | "failed" | "uncertain"
  >("idle");
  const inFlight = useRef(false);
  const disabled =
    !online ||
    status === "pending" ||
    status === "done" ||
    status === "uncertain";
  async function send(
    action: Action,
    accept: (result: Awaited<ReturnType<Dispatch>>) => boolean = (answer) =>
      answer === true,
  ) {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setStatus("pending");
    try {
      const answer = await dispatch(nodeId, action);
      setStatus(accept(answer) ? "done" : "uncertain");
    } catch (error) {
      setStatus(error === "outcome_unknown" ? "uncertain" : "failed");
    } finally {
      inFlight.current = false;
    }
  }
  return { disabled, send, status };
}
