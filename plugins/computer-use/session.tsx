import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Json } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  Copy,
  type IconComponent,
  Monitor,
  Pause,
  Play,
  Stop,
} from "@inf.codes/ui/components/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { useEffect, useState } from "react";
import {
  call,
  plugin,
  readReview,
  type Session,
  type Status,
  useAction,
} from "./model";

function Pairing({ code }: { code?: string }) {
  const { t } = useTranslation(plugin);
  const [message, setMessage] = useState("");
  if (!code) return <p className="ui-hint">{t("pairLost")}</p>;
  return (
    <div className="grid min-w-0 gap-2">
      <p className="ui-hint">{t("pairHint")}</p>
      <code className="select-all rounded-lg bg-muted p-2 text-sm [overflow-wrap:anywhere]">
        {code}
      </code>
      <Button
        type="button"
        className="min-h-10 justify-self-start"
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setMessage("copied");
          } catch {
            setMessage("copyFailed");
          }
        }}
      >
        <Copy aria-hidden="true" />
        {t("copy")}
      </Button>
      {message && <p role="status">{t(message)}</p>}
    </div>
  );
}

function Review({
  status,
  session,
  dispatch,
  retry,
  onResult,
}: {
  status: Status;
  session: Session;
  dispatch: Dispatch;
  retry: number;
  onResult: (value: ReturnType<typeof readReview> | null) => void;
}) {
  const { scope, node, online } = status;
  const { id, chatId, ticket } = session;
  useEffect(() => {
    if (!online) return;
    let live = true;
    const payload: Record<string, Json> = {
      id,
      chatId,
      ...(ticket && { ticket }),
    };
    void call(dispatch, status, "review", payload).then(
      (value) => {
        if (live) onResult(readReview(value, session) ?? null);
      },
      () => {
        if (live) onResult(null);
      },
    );
    return () => {
      live = false;
    };
  }, [scope, node, online, id, chatId, ticket, dispatch, retry, onResult]);
  return null;
}

function SessionButton({
  icon: Icon,
  label,
  compact,
  disabled,
  stop,
  onClick,
}: {
  icon: IconComponent;
  label: string;
  compact: boolean;
  disabled: boolean;
  stop?: boolean;
  onClick: () => void;
}) {
  const button = (
    <Button
      type="button"
      aria-label={label}
      className={compact ? "size-10" : "min-h-10 sm:min-h-8"}
      size={compact ? "icon" : "default"}
      variant={stop ? "destructive" : compact ? "ghost" : "outline"}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden="true" />
      {!compact && label}
    </Button>
  );
  return compact ? (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  ) : (
    button
  );
}

export function Access({
  dispatch,
  status,
  session,
  code,
  chat,
  computer,
  provider,
  openChat,
}: {
  dispatch: Dispatch;
  status: Status;
  session: Session;
  code?: string;
  chat?: string;
  openChat?: () => void;
  computer: string;
  provider: string;
}) {
  const { t, i18n } = useTranslation(plugin);
  const [review, setReview] = useState<ReturnType<typeof readReview> | null>();
  const [retry, setRetry] = useState(0);
  const { run, busy, error } = useAction(dispatch, status);
  const { id, chatId, ticket } = session;
  const paused = session.status === "paused";
  const pairing = session.status === "pairing";
  const pending = !!ticket && !paused;
  const compact = !openChat;
  const disabled = !status.online || !!busy;
  const time = new Date(session.expiresAt).toLocaleTimeString(i18n.language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const state = !status.online
    ? t("offline")
    : pending
      ? t("wait")
      : t(`status.${session.status}`);
  const decide = (allow: boolean) => {
    if (ticket && (!allow || review?.proof))
      void run("decide", {
        id,
        chatId,
        ticket,
        allow,
        ...(allow && review?.proof && { proof: review.proof }),
      });
  };
  const controls = (
    <>
      {!pairing && session.status !== "connecting" && (
        <SessionButton
          compact={compact}
          icon={paused ? Play : Pause}
          label={t(paused ? "resume" : "pause")}
          disabled={disabled || (paused && error === "unknown")}
          onClick={() => void run(paused ? "resume" : "pause", { id, chatId })}
        />
      )}
      <SessionButton
        compact={compact}
        icon={Stop}
        label={t("disconnect")}
        stop
        disabled={disabled}
        onClick={() => void run("disconnect", { id, chatId })}
      />
    </>
  );
  return (
    <section
      aria-label={t("active")}
      className={`ui-card grid min-w-0 text-sm [overflow-wrap:anywhere] ${compact ? "gap-1.5 px-3 pt-1.5 pb-3" : "gap-3 p-3 sm:p-4"}`}
    >
      {!pairing && (
        <Review
          status={status}
          session={session}
          dispatch={dispatch}
          retry={retry}
          onResult={setReview}
        />
      )}
      <div>
        <div className="flex items-center justify-between gap-2">
          <div
            role="status"
            className="flex min-w-0 items-center gap-2 font-medium"
          >
            <Monitor aria-hidden="true" className="size-4 shrink-0" />
            {compact && pending ? (
              <span>
                {t("title")}
                <span className="sr-only"> · {state}</span>
              </span>
            ) : (
              t("access", { status: state })
            )}
          </div>
          {compact && (
            <div className="flex shrink-0 items-center gap-1">{controls}</div>
          )}
        </div>
        <p className={compact ? "ui-hint" : "ui-hint mt-1"}>
          <bdi>{chat ?? computer}</bdi> · <bdi>{provider}</bdi>
          {review?.target && (
            <>
              {" "}
              · <bdi>{review.target}</bdi>
            </>
          )}
        </p>
        {!pairing && !(compact && pending) && (
          <p className="ui-hint">{t("until", { time })}</p>
        )}
      </div>
      {pairing && status.online && <Pairing code={code} />}
      {chat && !pairing && (
        <p className="ui-hint">
          {session.tools.map((tool) => t(`tool.${tool}`)).join(" · ")}
        </p>
      )}
      {review === null && <p role="alert">{t("reviewFailed")}</p>}
      {pending && (
        <fieldset aria-label={t("request")} className="grid min-w-0 gap-2">
          {review?.tool && (
            <div
              className={
                compact
                  ? "flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1"
                  : "grid gap-1"
              }
              role="alert"
            >
              <strong className="font-medium">
                {t(`action.${review.tool}`)}
              </strong>
              {(review.label || review.parameter) && (
                <bdi
                  className={`min-w-0 max-w-full select-text whitespace-pre-wrap rounded-lg bg-muted font-mono text-sm ${compact ? "px-2 py-0.5" : "p-2"}`}
                >
                  {review.label || t(`input.${review.parameter}`)}
                </bdi>
              )}
              {review.typing && (
                <div className="grid w-full min-w-0 gap-1">
                  <span className="ui-hint">{t("inputText")}</span>
                  <bdi className="select-text whitespace-pre-wrap rounded-lg bg-muted p-2 font-mono text-sm">
                    {review.parameter}
                  </bdi>
                </div>
              )}
              {!compact && <p className="ui-hint">{t("review")}</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              className="min-h-10"
              disabled={
                disabled ||
                error === "unknown" ||
                !review?.tool ||
                !review.proof
              }
              onClick={() => decide(true)}
            >
              {!compact && <Check aria-hidden="true" />}
              {t("allow")}
            </Button>
            <Button
              className="min-h-10"
              variant="outline"
              disabled={disabled}
              onClick={() => decide(false)}
            >
              {t("reject")}
            </Button>
          </div>
        </fieldset>
      )}
      {(!compact || error || review === null) && (
        <div className="flex flex-wrap gap-2">
          {openChat && !pairing && session.status !== "connecting" && (
            <Button
              className="min-h-10 sm:min-h-8"
              variant="outline"
              onClick={openChat}
            >
              {t("openChat")}
            </Button>
          )}
          {!compact && controls}
          {(error || review === null) && (
            <Button
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setRetry((n) => n + 1);
                void run("status");
              }}
            >
              {t("refresh")}
            </Button>
          )}
        </div>
      )}
      {error && <p role="alert">{t(error)}</p>}
    </section>
  );
}
