import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  type Plugin,
  type PluginContext,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { LockKeyhole } from "@inf.codes/ui/components/icons";
import { toast } from "@inf.codes/ui/components/toast";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useChatSurface } from "../chats/model";
import { useComputers } from "../devices/display";
import { type Field, SecretField, validValue } from "./field";

type Ticket = { chatId: string; requestId: string };

function details(value: Json, ticket: Ticket) {
  if (
    !isObject(value) ||
    value.chatId !== ticket.chatId ||
    value.requestId !== ticket.requestId ||
    typeof value.path !== "string" ||
    !value.path ||
    !(value.purpose === null || typeof value.purpose === "string") ||
    !Array.isArray(value.fields) ||
    !value.fields.length ||
    value.fields.length > 16
  )
    return;
  const fields: Field[] = [];
  for (const field of value.fields) {
    if (
      !isObject(field) ||
      typeof field.name !== "string" ||
      !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(field.name) ||
      fields.some((f) => f.name === field.name) ||
      !(field.description === null || typeof field.description === "string")
    )
      return;
    fields.push({ name: field.name, description: field.description });
  }
  return { path: value.path, purpose: value.purpose, fields };
}

function RequestForm({
  dispatch,
  nodeId,
  chatId,
  requestId,
}: Ticket & {
  dispatch: Dispatch;
  nodeId: string;
}) {
  const { t } = useTranslation("secrets");
  const device = useComputers()(nodeId);
  const [request, setRequest] = useState<ReturnType<typeof details>>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [closed, setClosed] = useState(false);

  const finish = useCallback(
    (result: Json) => {
      setClosed(true);
      const status = isObject(result) ? result.status : null;
      if (result === true || status === "cancelled") return;
      toast.add(
        status === "written"
          ? { type: "success", title: t("saved") }
          : {
              type: "error",
              title: t(status === "conflict" ? "conflict" : "failed"),
            },
      );
    },
    [t],
  );

  useEffect(() => {
    let current = true;
    const payload = { chatId, requestId };
    async function read() {
      if (attempt > 0) {
        const result = await dispatch(nodeId, {
          plugin: "secrets",
          action: "status",
          payload,
        });
        if (!current) return;
        if (!isObject(result)) throw Error();
        if (result.status !== "pending") return finish(result);
      }
      const value = await dispatch(nodeId, {
        plugin: "secrets",
        action: "details",
        payload,
      });
      const next = details(value, payload);
      if (!next) throw Error();
      if (current) setRequest(next);
    }
    void read().catch(() => {
      if (current) setError("loadError");
    });
    return () => {
      current = false;
    };
  }, [nodeId, chatId, requestId, dispatch, attempt, finish]);

  async function send(form: HTMLFormElement, values?: Record<string, string>) {
    if (busy) return;
    setBusy(true);
    setError("");
    if (!values) form.reset();
    try {
      const result = await dispatch(nodeId, {
        plugin: "secrets",
        action: values ? "submit" : "cancel",
        payload: { chatId, requestId, ...(values && { values }) },
      });
      form.reset();
      finish(result);
    } catch (reason) {
      if (reason === "invalid_payload" && values) {
        setError("invalid");
      } else {
        // Never replay a mutation with an unknown outcome. Re-read the
        // ticket before showing empty fields for any further user action.
        form.reset();
        setRequest(undefined);
        setError(reason === "unavailable" ? "unavailable" : "unknown");
      }
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const entries = request.fields.map(({ name }, i) => [
      name,
      String(data.get(`field-${i}`) ?? ""),
    ]);
    if (entries.some(([, value]) => !validValue(value))) {
      setError("invalid");
      return;
    }
    void send(form, Object.fromEntries(entries));
  }

  if (closed) return null;
  return (
    <form
      data-secret-panel=""
      aria-label={t("title")}
      className="ui-card ui-reveal @container px-3 pt-3 sm:px-4 sm:pt-4 text-xs leading-4 [overflow-wrap:anywhere]"
      onSubmit={submit}
      autoComplete="off"
      translate="no"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <LockKeyhole className="size-4 shrink-0" aria-hidden="true" />
          {t("title")}
        </h3>
        <span
          className="flex min-w-0 items-center gap-1 text-muted-foreground"
          dir="ltr"
        >
          <device.Icon className="size-3.5 shrink-0" aria-hidden="true" />
          <bdi>{device.fullName}</bdi>
        </span>
      </div>
      {request ? (
        <>
          {request.purpose && (
            <p dir="auto" className="mt-1 text-sm">
              {request.purpose}
            </p>
          )}
          <p dir="ltr" className="mt-1 font-mono select-text">
            {request.path}
          </p>
          <p className="mt-1 text-muted-foreground">{t("notice")}</p>
          <fieldset
            className="mt-3 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3"
            disabled={busy}
            onInput={() => setError("")}
          >
            {request.fields.map((field, index) => (
              <SecretField
                key={field.name}
                field={field}
                index={index}
                invalid={() => setError("invalid")}
              />
            ))}
          </fieldset>
        </>
      ) : (
        !error && (
          <p role="status" className="mt-2 text-muted-foreground">
            {t("loading")}
          </p>
        )
      )}
      <div className="bottom-0 flex flex-wrap items-center justify-end gap-2 bg-card py-2 sm:py-3 [@media(min-height:480px)]:sticky">
        {error && (
          <p
            role="alert"
            className="me-auto min-w-0 basis-full text-destructive @lg:basis-1/2"
          >
            {t(error)}
          </p>
        )}
        <Button
          className="h-10 md:pointer-fine:h-8"
          variant="ghost"
          type="button"
          disabled={busy}
          onClick={(event) => {
            const form = event.currentTarget.form;
            if (form) void send(form);
          }}
        >
          {t("cancel")}
        </Button>
        {request ? (
          <Button
            type="submit"
            className="h-10 md:pointer-fine:h-8"
            disabled={busy}
          >
            {t("save")}
          </Button>
        ) : (
          error && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                setError("");
                setAttempt((i) => i + 1);
              }}
            >
              {t("retry")}
            </Button>
          )
        )}
      </div>
    </form>
  );
}

function Secrets({ state, dispatch }: PluginContext) {
  const { chat } = useChatSurface();
  const route = useRoute();
  if (route !== "/" || !chat?.online || chat.item.archived) return null;
  const requests = state.nodes[chat.nodeId]?.snapshot?.plugins.secrets;
  const requestId = isObject(requests) && requests[chat.item.id];
  if (typeof requestId !== "string" || !requestId) return null;
  return (
    <RequestForm
      key={JSON.stringify([chat.nodeId, chat.item.id, requestId])}
      dispatch={dispatch}
      nodeId={chat.nodeId}
      chatId={chat.item.id}
      requestId={requestId}
    />
  );
}

export default {
  id: "secrets",
  optional: true,
  slot: "chats.widgets",
  Component: Secrets,
} satisfies Plugin;
