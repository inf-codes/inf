import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { ShieldAlert } from "@inf.codes/ui/components/icons";
import { useI18n } from "@inf.codes/ui-runtime";
import { useLayoutEffect } from "react";
import type { useFreehand } from "./freehand";
import type { Choice } from "./models";

export function FreehandAccess({
  mode,
  disabled,
  device,
  selected,
  reset,
}: {
  mode: ReturnType<typeof useFreehand>;
  disabled: boolean;
  device: string;
  selected?: Choice;
  reset: () => void;
}) {
  const { t } = useI18n("ui");
  const { active, requested, cancel } = mode;
  useLayoutEffect(() => {
    if (disabled && requested) cancel();
  }, [disabled, requested, cancel]);
  if (active) {
    const description = t("Turn off Freehand · Full access on {device}", {
      device,
    });
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-8 w-auto min-w-8 gap-1 rounded-full bg-destructive/10 px-1.5 text-xs text-destructive disabled:opacity-100 pointer-coarse:h-10 @max-[21rem]/editor:px-1"
        aria-label={t("Full access")}
        aria-description={description}
        title={description}
        disabled={disabled}
        onClick={() => {
          mode.leave();
          reset();
        }}
      >
        <ShieldAlert aria-hidden className="size-4 [--icon-fill:0]" />
        <span className="hidden @min-[26rem]/editor:inline">
          {t("Full access")}
        </span>
        <span className="text-[11px] @min-[26rem]/editor:hidden">
          {t("Full")}
        </span>
      </Button>
    );
  }
  if (!requested || disabled)
    return selected ? (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 gap-1 rounded-full px-1.5 text-xs pointer-coarse:h-10"
        disabled={disabled}
        onClick={() => mode.select(selected)}
      >
        <ShieldAlert aria-hidden className="size-4" />
        {t("Review access")}
      </Button>
    ) : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogTitle>{t("Enable Freehand for this chat?")}</DialogTitle>
        <p>
          <strong className="mb-1 block wrap-anywhere">
            {t("Full access")} · {device}
            {requested.model && ` · ${requested.modelName || requested.model}`}
          </strong>
          {t(
            "Freehand can run commands, change files outside the project and access the network without asking. Only use it with projects you trust.",
          )}
        </p>
        <p className="text-muted-foreground">
          {t(
            "Switch providers or reload Inf to end access for new messages. Queued messages keep their access.",
          )}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={cancel}>
            {t("Cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              mode.confirm();
              reset();
            }}
          >
            {t("Enable Freehand")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
