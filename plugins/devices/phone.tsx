import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  CircleAlert,
  Clock,
  Keyboard,
  QrCode,
} from "@inf.codes/ui/components/icons";
import { useI18n } from "@inf.codes/ui-runtime";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { phoneCode } from "./qr";

type Code = ReturnType<typeof phoneCode>;
function CodeImage({ phone, code }: { phone: string; code: Code }) {
  const { t: tr } = useI18n("ui");
  const label = tr("QR code for {phone}", { phone });
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`-4 -4 ${code.size} ${code.size}`}
      className="mx-auto aspect-square w-full max-w-[340px] rounded-xl bg-white"
      shapeRendering="crispEdges"
    >
      <title>{label}</title>
      <rect x="-4" y="-4" width={code.size} height={code.size} fill="white" />
      <path d={code.path} fill="black" />
    </svg>
  );
}

export function Expiry({ expiresAt }: { expiresAt: number }) {
  const { t: tr, locale } = useI18n("ui");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, expiresAt - Math.floor(now / 1000));
  const expiry = new Date(expiresAt * 1000);
  return (
    <time
      dateTime={expiry.toISOString()}
      title={tr("Expires at {time}", {
        time: expiry.toLocaleTimeString(locale),
      })}
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
    >
      <Clock aria-hidden="true" className="size-3.5" />
      {tr("Expires in")} {Math.floor(left / 60)}:
      {String(left % 60).padStart(2, "0")}
    </time>
  );
}

function Instructions({ scan }: { scan: boolean }) {
  const { t: tr } = useI18n("ui");
  return (
    <ol className="space-y-5">
      <li className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-xs font-medium text-primary-foreground"
        >
          1
        </span>
        <div className="space-y-1">
          <h3 className="font-medium leading-5">{tr("On your phone")}</h3>
          <p className="ui-hint">
            {tr("Open Inf and tap")}{" "}
            <strong className="font-medium text-foreground">
              {scan ? tr("Scan QR code") : tr("Enter invitation code")}
            </strong>
            {scan
              ? tr(". Point the camera here")
              : tr(". Paste the code, tap Continue")}
            {tr(", then tap")}{" "}
            <strong className="font-medium text-foreground">
              {tr("Connect")}
            </strong>
            .
          </p>
          <p className="text-xs leading-4 text-muted-foreground">
            {tr("Already paired? Open Devices → Connect computer first.")}
          </p>
        </div>
      </li>
      <li className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium"
        >
          2
        </span>
        <div className="space-y-1">
          <h3 className="font-medium leading-5">
            {tr("Confirm on this computer")}
          </h3>
          <p className="ui-hint">
            {tr(
              "Compare the seven emoji on both screens. Approve only if they match in order.",
            )}
          </p>
        </div>
      </li>
    </ol>
  );
}

export function PhonePairing({
  phone,
  token,
  expiresAt,
  approval,
  fallback,
  busy,
  cancel,
  error,
  lan,
  loopback,
  connected,
}: {
  phone: string;
  token: string;
  expiresAt: number;
  approval?: ReactNode;
  fallback: ReactNode;
  busy: boolean;
  cancel(): void;
  error: string;
  lan: boolean;
  loopback: boolean;
  connected?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [manual, setManual] = useState(false);
  const code = useMemo(() => {
    try {
      return phoneCode(token);
    } catch {
      // A custom relay with a very long URL might exceed a QR's capacity.
      return null;
    }
  }, [token]);
  const scan = !manual && !!code;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
    >
      <DialogContent
        className={`grid-cols-1 gap-4 overflow-x-hidden overflow-y-auto overscroll-contain ${approval || !scan ? "sm:max-w-md" : "sm:max-w-[min(40rem,calc(100%-2rem))]"}`}
      >
        <DialogHeader className="gap-1">
          <DialogTitle>{tr("Connect phone")}</DialogTitle>
          <DialogDescription className="wrap-anywhere" aria-live="polite">
            {approval
              ? tr(
                  "This phone will be able to read chats and run commands on the computers in this network.",
                )
              : tr("Use this one-time code only on a phone you trust.")}
          </DialogDescription>
        </DialogHeader>
        {lan ? (
          <p className="ui-hint">
            {tr(
              "Local network only. Keep the phone on the same network as this computer.",
            )}
          </p>
        ) : (
          (loopback || connected === false) && (
            <p
              role="status"
              className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-xs leading-4"
            >
              <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
              {loopback
                ? tr(
                    "This relay only works on this computer. Use a relay your phone can reach.",
                  )
                : tr("Waiting for the relay connection…")}
            </p>
          )
        )}
        {approval ?? (
          <div
            className={`grid min-w-0 grid-cols-1 items-center gap-5 ${scan ? "sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]" : ""}`}
          >
            <Instructions scan={scan} />
            {scan && code ? <CodeImage phone={phone} code={code} /> : fallback}
          </div>
        )}
        {error && (
          <p className="wrap-anywhere text-danger" role="alert">
            {error}
          </p>
        )}
        <div className="-mx-5 -mb-5 flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
          <Expiry expiresAt={expiresAt} />
          {!approval && code && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              className="pointer-coarse:min-h-10"
              onClick={() => setManual(!manual)}
            >
              {manual ? (
                <QrCode aria-hidden="true" />
              ) : (
                <Keyboard aria-hidden="true" />
              )}
              {manual
                ? tr("Back to QR code")
                : tr("Use invitation code instead")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
