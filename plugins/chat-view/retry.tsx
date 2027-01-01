import repeat from "@iconify-icons/ph/arrow-counter-clockwise";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  errorMessage,
  Icon,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useRef, useState } from "react";

export function Retry({ turn }: { turn: Turn }) {
  const { t } = useI18n("errors");
  const { plugin, state, error } = useCore();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const sending = useRef(false);
  const operation = useRef<string>(undefined);
  const pending = !!state?.turns.some(
    (t) =>
      t.chatId === turn.chatId &&
      ["running", "waiting_for_input"].includes(t.status),
  );
  // Core retries are always read-only. Freehand requires an explicit send
  // from the composer, where the user can review full access again.
  if (
    turn.providerId === "inf.provider-freehand" ||
    state?.turns.some((t) => t.retryOf === turn.id)
  )
    return null;
  async function retry() {
    if (sending.current || pending || error) return;
    sending.current = true;
    setBusy(true);
    setProblem("");
    try {
      operation.current ??=
        crypto.randomUUID?.() ??
        crypto.getRandomValues(new Uint32Array(4)).join("-");
      await plugin("inf.conversation", "retry", {
        turnId: turn.id,
        operationId: operation.current,
      });
      setOpen(false);
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        disabled={!!error || pending}
      >
        <Icon glyph={repeat} size={14} />
        {t("retry")}
      </Button>
      <DialogContent showCloseButton={false}>
        <DialogTitle>{t("confirm")}</DialogTitle>
        {turn.status === "interrupted" && (
          <p className="font-medium">{t("interruption")}</p>
        )}
        <p className="text-dim">{t("notice")}</p>
        {problem && (
          <p role="alert" className="wrap-anywhere text-danger">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            {t("cancel")}
          </Button>
          <Button disabled={busy || pending || !!error} onClick={retry}>
            {t("resend")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
