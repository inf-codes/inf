import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { type ReactNode, useMemo, useState } from "react";
import { phoneCode } from "./qr";

type Code = ReturnType<typeof phoneCode>;
function CodeImage({ phone, code }: { phone: string; code: Code }) {
  const label = `QR code for ${phone}`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`-4 -4 ${code.size} ${code.size}`}
      className="mx-auto aspect-square w-full max-w-[340px] rounded-md bg-white"
      shapeRendering="crispEdges"
    >
      <title>{label}</title>
      <rect x="-4" y="-4" width={code.size} height={code.size} fill="white" />
      <path d={code.path} fill="black" />
    </svg>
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
  loopback: boolean;
  connected?: boolean;
}) {
  const [manual, setManual] = useState(false);
  const code = useMemo(() => {
    try {
      return phoneCode(token);
    } catch {
      // A custom relay with a very long URL might exceed a QR's capacity.
      return null;
    }
  }, [token]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect phone</DialogTitle>
          <DialogDescription>
            {approval
              ? "Check the fingerprint on both devices before granting access."
              : "Open Inf on your phone and tap Scan QR code."}
          </DialogDescription>
        </DialogHeader>
        {approval ??
          (manual || !code ? (
            fallback
          ) : (
            <>
              <CodeImage phone={phone} code={code} />
              <p className="text-center text-xs text-muted-foreground">
                Expires at {new Date(expiresAt * 1000).toLocaleTimeString()}.
                Confirm the fingerprint here after scanning.
              </p>
              {connected === false && (
                <p
                  role="status"
                  className="text-center text-xs text-muted-foreground"
                >
                  Waiting for the relay connection…
                </p>
              )}
              {loopback && (
                <p className="text-xs text-muted-foreground">
                  This network uses a local relay. A separate phone cannot reach
                  this computer via loopback.
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => setManual(true)}
              >
                Use invitation code instead
              </Button>
            </>
          ))}
        {error && (
          <p className="wrap-anywhere text-danger" role="alert">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
