import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Json } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  Copy,
  Monitor,
  Pause,
  Play,
  Stop,
} from "@inf.codes/ui/components/icons";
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

export function Access({
  dispatch,
  status,
  session,
  code,
  chat,
  computer,
  openChat,
}: {
  dispatch: Dispatch;
  status: Status;
  session: Session;
  code?: string;
  chat?: string;
  openChat?: () => void;
  computer: string;
}) {
  const { t, i18n } = useTranslation(plugin);
  const [review, setReview] = useState<ReturnType<typeof readReview> | null>();
  const [retry, setRetry] = useState(0);
  const { run, busy, error } = useAction(dispatch, status);
  const { id, chatId, ticket } = session;
  const paused = session.status === "paused";
  const pairing = session.status === "pairing";
  const pending = !!ticket && !paused;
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
  return (
    <section
      aria-label={t("active")}
      className="ui-card grid min-w-0 gap-3 p-3 text-sm [overflow-wrap:anywhere] sm:p-4"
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
        <div role="status" className="flex items-center gap-2 font-medium">
          <Monitor aria-hidden="true" className="size-4 shrink-0" />
          {t("access", { status: state })}
        </div>
        <p className="ui-hint mt-1">
          <bdi>{chat ?? computer}</bdi> · <bdi>{session.provider}</bdi>
          {review?.target && (
            <>
              {" "}
              · <bdi>{review.target}</bdi>
            </>
          )}
        </p>
        {!pairing && <p className="ui-hint">{t("until", { time })}</p>}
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
            <div className="grid gap-1" role="alert">
              <strong className="font-medium">
                {t(`tool.${review.tool}`)}
              </strong>
              {review.detail && (
                <bdi className="max-h-28 select-text overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-2 font-mono text-sm">
                  {review.detail}
                </bdi>
              )}
              <p className="ui-hint">{t("review")}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              className="min-h-10"
              disabled={disabled || !review?.tool || !review.proof}
              onClick={() => decide(true)}
            >
              <Check aria-hidden="true" />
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
        {!pairing && session.status !== "connecting" && (
          <Button
            className="min-h-10 sm:min-h-8"
            variant="outline"
            disabled={disabled}
            onClick={() =>
              void run(paused ? "resume" : "pause", { id, chatId })
            }
          >
            {paused ? (
              <Play aria-hidden="true" />
            ) : (
              <Pause aria-hidden="true" />
            )}
            {t(paused ? "resume" : "pause")}
          </Button>
        )}
        <Button
          className="min-h-10 sm:min-h-8"
          variant="destructive"
          disabled={disabled}
          onClick={() => void run("disconnect", { id, chatId })}
        >
          <Stop aria-hidden="true" />
          {t("disconnect")}
        </Button>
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
      {error && <p role="alert">{t(error)}</p>}
    </section>
  );
}
