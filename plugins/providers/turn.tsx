import { useTranslation } from "@inf.codes/i18n";
import type { Action, Dispatch, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { CircleStop, LoaderCircle, ShieldQuestion, Square } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { LastReply, useChatComposer } from "../chats/model";
import {
  active,
  readProviders,
  readTurn,
  type Turn,
  turnAction,
} from "./model";

function useControl(dispatch: Dispatch) {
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
  async function send(action: Action) {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setStatus("pending");
    try {
      const answer = await dispatch(nodeId, action);
      setStatus(answer === true ? "done" : "uncertain");
    } catch (error) {
      setStatus(error === "outcome_unknown" ? "uncertain" : "failed");
    } finally {
      inFlight.current = false;
    }
  }
  return { disabled, send, status };
}

function StopAction({
  dispatch,
  id,
  turn,
}: {
  dispatch: Dispatch;
  id: string;
  turn: Turn;
}) {
  const { t } = useTranslation("providers");
  const { disabled, send, status } = useControl(dispatch);
  const stopping =
    turn.status === "cancelling" || status === "pending" || status === "done";
  return (
    <>
      <Button
        type="button"
        className="ml-auto size-9 rounded-md sm:size-8"
        size="icon"
        aria-label={t(stopping ? "stopping" : "stop")}
        title={t(stopping ? "stopping" : "stop")}
        disabled={disabled || stopping}
        onClick={() => void send(turnAction(id, turn.id))}
      >
        {stopping ? (
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Square className="size-3.5 fill-current" aria-hidden="true" />
        )}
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
  const turn = readTurn(state, nodeId, id);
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

function Approval({
  dispatch,
  id,
  turn,
  permission,
}: {
  dispatch: Dispatch;
  id: string;
  turn: Turn;
  permission: Turn["permissions"][number];
}) {
  const { t } = useTranslation("providers");
  const { disabled, status, send } = useControl(dispatch);
  const decide = (allow: boolean) =>
    void send(turnAction(id, turn.id, { permissionId: permission.id, allow }));
  return (
    <fieldset
      className="min-w-0 space-y-3 rounded-xl border bg-card p-3"
      disabled={disabled || turn.status !== "waiting"}
    >
      <legend className="sr-only">
        {t("permission", { tool: permission.tool })}
      </legend>
      <p className="flex items-center gap-2 text-sm font-medium">
        <ShieldQuestion className="size-4 shrink-0" aria-hidden="true" />
        {t("permission", { tool: permission.tool })}
      </p>
      <pre
        className="max-h-40 overflow-auto overscroll-contain text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]"
        dir="auto"
      >
        {permission.description}
      </pre>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-10 sm:h-8"
          onClick={() => decide(false)}
        >
          {t("deny")}
        </Button>
        <Button
          type="button"
          className="h-10 sm:h-8"
          onClick={() => decide(true)}
        >
          {t("allow")}
        </Button>
      </div>
      {(status === "uncertain" || status === "failed") && (
        <p role="alert" className="text-xs">
          {t(status === "uncertain" ? "uncertain" : "respondFailed")}
        </p>
      )}
    </fieldset>
  );
}

export function Timeline({ state, dispatch }: PluginContext) {
  const { t, i18n } = useTranslation("providers");
  const { nodeId, id, online } = useChatComposer();
  const lastReply = useContext(LastReply);
  const turn = readTurn(state, nodeId, id);
  if (!id || !turn) return null;
  const provider = readProviders(state, nodeId).find(
    (item) => item.id === turn.choice.provider,
  );
  const busy = active(turn);
  const format = new Intl.NumberFormat(i18n.language);
  const label = provider?.name ?? turn.choice.provider;
  const failed = turn.status === "failed";
  const errorKey = `errors.${turn.error}`;
  return (
    <div className="space-y-3 text-[13px] [overflow-wrap:anywhere]">
      {turn.thinking && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">{t("thinking")}</summary>
          <p dir="auto" className="mt-2 whitespace-pre-wrap">
            {turn.thinking}
          </p>
        </details>
      )}
      {!!turn.tools.length && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">
            {t("tools", { total: turn.tools.length })}
          </summary>
          <ul className="mt-2 space-y-1">
            {turn.tools.map((tool) => (
              <li
                key={tool.id}
                className="flex flex-wrap justify-between gap-2"
              >
                <span dir="auto">{tool.name}</span>
                <span>
                  {t(`tool.${tool.status}`, { defaultValue: tool.status })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {turn.text && turn.id !== lastReply && (
        <p
          dir="auto"
          className="text-[14px] leading-[21px] whitespace-pre-wrap"
        >
          {turn.text}
        </p>
      )}
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        {busy && online && (
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        )}
        {turn.status === "cancelled" && (
          <CircleStop className="size-3.5" aria-hidden="true" />
        )}
        <span>
          {label} ·{" "}
          {busy && !online ? t("notConnected") : t(`status.${turn.status}`)}
        </span>
        {turn.usage && (
          <span>
            {t("usage", {
              input: format.format(turn.usage.input),
              output: format.format(turn.usage.output),
            })}
          </span>
        )}
      </div>
      {failed && (
        <p role="alert">
          {t(errorKey, { defaultValue: t("errors.provider_failed") })}
        </p>
      )}
      {turn.status === "interrupted" && <p role="alert">{t("interrupted")}</p>}
      {turn.status === "waiting" &&
        turn.permissions.map((permission) => (
          <Approval
            key={JSON.stringify([turn.id, permission.id])}
            dispatch={dispatch}
            id={id}
            turn={turn}
            permission={permission}
          />
        ))}
    </div>
  );
}
