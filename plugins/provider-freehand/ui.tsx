import hand from "@iconify-icons/ph/hand-palm";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { defineView, Icon, useI18n } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useState } from "react";
import type { FreehandControl } from "../composer/freehand";

function Toggle({ control }: { control: FreehandControl }) {
  const { t } = useI18n("ui");
  const { active, disabled, device, change, mounted } = control;
  const [open, show] = useState(false);
  useLayoutEffect(() => {
    mounted(true);
    return () => mounted(false);
  }, [mounted]);
  useLayoutEffect(() => {
    if (disabled) show(false);
  }, [disabled]);
  const description = active
    ? t("Turn off Freehand · Full access on {device}", { device })
    : t("Use Freehand in this chat");
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={active ? "destructive" : "ghost"}
        className="h-8 min-w-8 gap-1 rounded-full px-1.5 text-xs pointer-coarse:h-10 pointer-coarse:min-w-10"
        role="switch"
        aria-checked={active}
        aria-label="Freehand"
        aria-description={description}
        title={description}
        disabled={disabled}
        onClick={() => (active ? change(false) : show(true))}
      >
        <Icon glyph={hand} size={16} />
        <span
          className={active ? undefined : "hidden @min-[34rem]/editor:inline"}
        >
          Freehand
        </span>
        {active && (
          <span className="hidden @min-[20rem]/editor:inline">
            · {t("Full access")}
          </span>
        )}
      </Button>
      <Dialog open={open && !disabled} onOpenChange={show}>
        <DialogContent showCloseButton={false}>
          <DialogTitle>{t("Enable Freehand for this chat?")}</DialogTitle>
          <p>
            <strong className="mb-1 block wrap-anywhere">
              {t("Full access")} · {device}
            </strong>
            {t(
              "Freehand can run commands, change files outside the project and access the network without asking. Only use it with projects you trust.",
            )}
          </p>
          <p className="text-muted-foreground">
            {t(
              "Freehand uses its own model and history. Turning it off or reloading Inf restores your previous model for new messages. Queued messages keep their access.",
            )}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => show(false)}>
              {t("Cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                show(false);
                change(true);
              }}
            >
              {t("Enable Freehand")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default defineView((ui) => {
  ui.slots.add<{ freehand?: FreehandControl }>(
    "composer.actions/v1",
    ({ freehand }) =>
      freehand ? <Toggle key={freehand.scope} control={freehand} /> : null,
  );
});
