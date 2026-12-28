import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import { active, type Turn } from "@inf.codes/plugin-sdk/chat";
import { IconSwap } from "@inf.codes/ui/agents/icon-swap";
import { Button } from "@inf.codes/ui/components/button";
import { LoaderCircle, Send, Stop } from "@inf.codes/ui/components/icons";
import { useContext } from "react";
import { useControl } from "../chats/control";
import { SteerContext, useChatComposer } from "../chats/model";

function StopAction({
  dispatch,
  id,
  turn,
}: {
  dispatch: Dispatch;
  id: string;
  turn: Turn;
}) {
  const { t } = useTranslation("chat-composer");
  const { disabled, send, status } = useControl(dispatch);
  const service = useChatService();
  if (!service) return null;
  const stopping =
    turn.status === "cancelling" || status === "pending" || status === "done";
  const label = t(
    stopping ? "stopping" : turn.status === "queued" ? "cancelQueued" : "stop",
  );
  return (
    <>
      <Button
        type="button"
        className="size-8 rounded-full"
        size="icon"
        aria-label={label}
        title={label}
        disabled={disabled || stopping}
        onClick={() =>
          void send(service.action("cancel", { id, turnId: turn.id }))
        }
      >
        <IconSwap id={stopping ? "stopping" : "stop"} className="relative">
          {stopping ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Stop className="size-3.5 [--icon-fill:0.72]" aria-hidden="true" />
          )}
        </IconSwap>
      </Button>
      {(status === "uncertain" || status === "failed") && (
        <p role="alert" className="basis-full text-xs">
          {t(status === "uncertain" ? "uncertain" : "stopFailed")}
        </p>
      )}
    </>
  );
}

export function Submit({ state, dispatch }: PluginContext) {
  const { nodeId, id } = useChatComposer();
  const service = useChatService();
  const turn = service?.turn(state, nodeId, id);
  if (!id || !turn || !active(turn)) return null;
  return (
    <StopAction
      key={JSON.stringify([nodeId, id, turn.id])}
      dispatch={dispatch}
      id={id}
      turn={turn}
    />
  );
}

export function Steer({ state }: PluginContext) {
  const { t } = useTranslation("chat-composer");
  const { nodeId, id } = useChatComposer();
  const steer = useContext(SteerContext);
  const service = useChatService();
  const turn = service?.turn(state, nodeId, id);
  if (!id || !steer || !turn || turn.status !== "running" || turn.forkOf)
    return null;
  const provider = service
    ?.agents(state, nodeId)
    .find((item) => item.id === turn.choice.provider);
  if (!service || !provider?.steer) return null;
  return (
    <Button
      type="button"
      className="size-8 rounded-full"
      size="icon"
      variant="secondary"
      aria-label={t("steer")}
      title={t("steer")}
      onClick={() =>
        steer((text) =>
          service.action("steer", {
            id,
            turnId: turn.id,
            text,
            requestId: crypto.randomUUID(),
          }),
        )
      }
    >
      <Send className="size-3.5" aria-hidden="true" />
    </Button>
  );
}
