import repeat from "@iconify-icons/ph/arrow-counter-clockwise";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { errorMessage, Icon, type Turn, useCore } from "@inf.codes/ui-runtime";
import { useRef, useState } from "react";

export function Retry({ turn }: { turn: Turn }) {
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
  if (state?.turns.some((t) => t.retryOf === turn.id)) return null;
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
        Retry turn
      </Button>
      <DialogContent showCloseButton={false}>
        <DialogTitle>Send this request again?</DialogTitle>
        {turn.status === "interrupted" && (
          <p className="font-medium">
            The connection was interrupted. The original request may already
            have run. Check the history before resending.
          </p>
        )}
        <p className="text-dim">
          This starts a new read-only turn with the original prompt and
          attachments. It may repeat actions or incur provider charges. Your
          draft stays unchanged.
        </p>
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
            Cancel
          </Button>
          <Button disabled={busy || pending || !!error} onClick={retry}>
            Send again
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
