import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, isObject, useChatService } from "@inf.codes/plugin-sdk";
import { type AgentInfo, active, type Turn } from "@inf.codes/plugin-sdk/chat";
import { IconSwap } from "@inf.codes/ui/agents/icon-swap";
import { Button } from "@inf.codes/ui/components/button";
import {
  GitFork,
  LoaderCircle,
  RotateCcw,
} from "@inf.codes/ui/components/icons";
import { useContext, useLayoutEffect, useRef } from "react";
import { useControl } from "../chats/control";
import { useChatComposer } from "../chats/model";
import { NavigationContext } from "../workbench/context";
export function NextAction({
  id,
  turn,
  provider,
  dispatch,
  title,
}: {
  id: string;
  turn: Turn;
  provider?: AgentInfo;
  dispatch: Dispatch;
  title: string;
}) {
  const { t } = useTranslation("chat-renderer");
  const { nodeId, locked } = useChatComposer();
  const navigation = useContext(NavigationContext);
  const { disabled, send, status } = useControl(dispatch);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const service = useChatService();
  const fork = turn.status === "completed";
  if (
    locked ||
    active(turn) ||
    !service ||
    !provider?.available ||
    !provider.enabled ||
    (fork ? !provider.fork || !navigation : !!turn.forkOf)
  )
    return null;
  const action = fork ? "fork" : "retry";
  const label = t(fork ? "fork" : "tryAgain");
  const Icon = status === "pending" ? LoaderCircle : fork ? GitFork : RotateCcw;
  function submit() {
    const payload = {
      id,
      turnId: turn.id,
      requestId: crypto.randomUUID(),
      ...(fork && {
        title: Array.from(t("forkName", { title }))
          .slice(0, 240)
          .join("")
          .trim(),
      }),
    };
    if (!service) return;
    void send(service.action(action, payload), (response) => {
      if (!isObject(response)) return false;
      if (!fork)
        return (
          typeof response.id === "number" && typeof response.text === "string"
        );
      if (typeof response.id !== "string" || !response.id) return false;
      if (mounted.current) navigation?.select({ nodeId, id: response.id });
      return true;
    });
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size={fork ? "icon" : "sm"}
        className={fork ? "size-8 rounded-full" : "h-8 text-xs"}
        disabled={disabled}
        onClick={submit}
        title={label}
        aria-label={label}
      >
        <IconSwap id={status} className="relative">
          <Icon
            aria-hidden="true"
            className={`size-3.5 ${status === "pending" ? "motion-safe:animate-spin" : ""}`}
          />
        </IconSwap>
        {!fork && label}
      </Button>
      {(status === "uncertain" || status === "failed") && (
        <span role="alert" className="basis-full">
          {t(status === "uncertain" ? "uncertain" : "lastFailed")}
        </span>
      )}
    </>
  );
}
