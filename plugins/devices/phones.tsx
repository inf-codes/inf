import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  type NetworkView,
} from "@inf.codes/plugin-sdk";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@inf.codes/ui/components/alert-dialog";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import { QrCode } from "@inf.codes/ui/components/icons";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { phoneDisplay } from "./display";
import { EditDevice } from "./edit-device";
import { qrMatrix, qrPath } from "./qr";

type Target = { local: string; phone: string; dispatch: Dispatch };
type Code = { size: number; path: string };

function readCode(response: unknown): Code {
  const rows = qrMatrix(response);
  return { size: rows.length + 8, path: qrPath(rows) };
}

function CodeImage({ phone, code }: { phone: string; code: Code }) {
  const { t } = useTranslation("devices");
  return (
    <svg
      role="img"
      aria-label={t("codeFor", { phone })}
      viewBox={`-4 -4 ${code.size} ${code.size}`}
      className="mx-auto aspect-square w-full max-w-[340px] rounded-md bg-white"
      shapeRendering="crispEdges"
    >
      <title>{t("codeFor", { phone })}</title>
      <path d={code.path} fill="black" />
    </svg>
  );
}

function ConnectPhone({
  local,
  devices,
  dispatch,
}: Omit<Target, "phone"> & Pick<NetworkView, "devices">) {
  const { t } = useTranslation("devices");
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<(Code & { id: string }) | "failed">();
  const send = useEffectEvent((action: "pair" | "cancel", payload?: string) =>
    dispatch(local, { plugin: "devices", action, payload }),
  );
  const paired = !!(code && code !== "failed" && devices?.[code.id]?.managed);

  useEffect(() => {
    if (paired) {
      setOpen(false);
      setCode(undefined);
    }
  }, [paired]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const request = send("pair");
    void request
      .then((response) => {
        if (!isObject(response) || typeof response.id !== "string")
          throw Error("Invalid invitation");
        if (active) setCode({ id: response.id, ...readCode(response.qr) });
      })
      .catch(() => {
        if (active) setCode("failed");
      });
    function dismiss() {
      setCode(undefined);
      setOpen(false);
    }
    const timer = setTimeout(dismiss, 60_000);
    function hide() {
      if (document.hidden) dismiss();
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
      // Wait for creation even if the owner closed the dialog immediately.
      void request
        .then((response) => {
          if (isObject(response) && typeof response.id === "string")
            return send("cancel", response.id);
        })
        .catch(() => {});
    };
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setCode(undefined);
        setOpen(next);
      }}
    >
      <DialogTrigger
        render={<Button type="button" className="min-h-10 sm:min-h-8" />}
      >
        <QrCode aria-hidden="true" />
        {t("connectPhone")}
      </DialogTrigger>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("connectPhone")}</DialogTitle>
          <DialogDescription>{t("scan")}</DialogDescription>
        </DialogHeader>
        {open && !paired && code && code !== "failed" ? (
          <>
            <CodeImage phone={code.id} code={code} />
            <p className="text-center text-xs text-muted-foreground">
              {t("pairHint")}
            </p>
          </>
        ) : (
          <p role="status" className="text-sm">
            {t(code === "failed" ? "pairFailed" : "waiting")}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RevokePhone({
  local,
  phone,
  dispatch,
  label,
}: Target & { label: string }) {
  const { t } = useTranslation("devices");
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<"busy" | "failed">();
  async function revoke() {
    setStatus("busy");
    try {
      await dispatch(local, {
        plugin: "devices",
        action: "revoke",
        payload: phone,
      });
      setOpen(false);
    } catch {
      setStatus("failed");
    }
  }
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (status === "busy") return;
        setStatus(undefined);
        setOpen(next);
      }}
    >
      <AlertDialogTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="min-h-10 sm:min-h-8"
            aria-label={[t("revoke"), label].join(" · ")}
          />
        }
      >
        {t("revoke")}
      </AlertDialogTrigger>
      <AlertDialogContent className="w-[calc(100%-2rem)]">
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">
            {t("revokeTitle", { phone: label })}
          </AlertDialogTitle>
          <AlertDialogDescription>{t("revokeHint")}</AlertDialogDescription>
        </AlertDialogHeader>
        {status === "failed" && (
          <p role="alert" className="text-sm text-destructive">
            {t("revokeFailed")}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={status === "busy"}>
            {t("cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={status === "busy"}
            onClick={revoke}
          >
            {t(status === "busy" ? "waiting" : "revoke")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function PairCode({
  local,
  phone,
  dispatch,
  close,
}: Target & { close(): void }) {
  const { t } = useTranslation("devices");
  const [code, setCode] = useState<Code | "missing" | "large">();
  useEffect(() => {
    let active = true;
    void dispatch(local, { plugin: "devices", action: "qr", payload: phone })
      .then((response) => {
        if (!active) return;
        setCode(readCode(response));
      })
      .catch((reason) => {
        if (active) setCode(reason === "invalid_payload" ? "large" : "missing");
      });
    const timer = setTimeout(close, 60000);
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    function onVisibility() {
      if (document.hidden) close();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [local, phone, dispatch, close]);

  if (!code || typeof code === "string")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t(code ?? "waiting", { phone })}
      </p>
    );

  return (
    <div className="flex flex-col items-center gap-3">
      <CodeImage phone={phone} code={code} />
      <p className="max-w-sm text-center text-sm">{t("scan")}</p>
      <p className="max-w-sm text-center text-xs text-muted-foreground">
        {t("private")}
      </p>
    </div>
  );
}

export function Phones({
  local,
  devices,
  canPairPhone,
  profiles,
  dispatch,
}: Pick<NetworkView, "devices" | "canPairPhone"> & {
  local: string;
  profiles?: Json;
  dispatch: Dispatch;
}) {
  const { t, i18n } = useTranslation("devices");
  const [selected, select] = useState<string>();
  const close = useCallback(() => select(undefined), []);
  const entries = Object.entries(devices ?? {}).filter(
    ([, d]) => d.kind === "phone",
  );
  const visible =
    selected && devices?.[selected]?.connectedAt === null
      ? selected
      : undefined;
  useEffect(() => {
    if (!visible) select(undefined);
  }, [visible]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ui-heading">{t("phones")}</h3>
        {canPairPhone && (
          <ConnectPhone local={local} devices={devices} dispatch={dispatch} />
        )}
      </div>
      {entries.length === 0 && !canPairPhone && (
        <p className="ui-empty">{t("setup")}</p>
      )}
      <ul className="ui-group">
        {entries.map(([id, { connectedAt, managed }]) => {
          const device = phoneDisplay(id, profiles);
          return (
            <li key={id} className="space-y-3 py-3">
              <div className="flex items-center gap-3">
                <device.Icon
                  className="size-[18px] shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p
                    className="text-sm font-medium [overflow-wrap:anywhere]"
                    dir="auto"
                  >
                    {device.label}
                  </p>
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {device.label !== id && (
                      <span>{connectedAt === null ? `${id} ·` : id}</span>
                    )}
                    {connectedAt !== null && (
                      <StatusDot active className="text-[var(--online)]" />
                    )}
                    {connectedAt === null
                      ? t("offline")
                      : t("since", {
                          time: new Date(connectedAt).toLocaleString(
                            i18n.language,
                            { dateStyle: "short", timeStyle: "short" },
                          ),
                        })}
                  </p>
                </div>
                {isObject(profiles) && (
                  <EditDevice
                    device={device}
                    target={local}
                    action="phoneProfile"
                    dispatch={dispatch}
                    online
                  />
                )}
              </div>
              <div className="empty:hidden sm:pl-7">
                {managed ? (
                  <RevokePhone
                    local={local}
                    phone={id}
                    label={device.fullName}
                    dispatch={dispatch}
                  />
                ) : (
                  connectedAt === null && (
                    <Button
                      variant="outline"
                      aria-expanded={visible === id}
                      onClick={() => select(visible === id ? undefined : id)}
                    >
                      <QrCode aria-hidden="true" />
                      {t(visible === id ? "hideQr" : "showQr")}
                    </Button>
                  )
                )}
              </div>
              {visible === id && (
                <PairCode
                  local={local}
                  phone={id}
                  dispatch={dispatch}
                  close={close}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
