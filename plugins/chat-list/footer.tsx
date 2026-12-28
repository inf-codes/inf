import { useTranslation } from "@inf.codes/i18n";
import type { BuiltinAction } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { useState } from "react";
import { metadata } from "../plugins/catalog";
import { PluginIcon } from "../plugins/row";

function FooterAction({ entry, content }: BuiltinAction) {
  const { t, i18n } = useTranslation(entry.manifest.id);
  const title = metadata(entry, i18n.language).title;
  const label = t("short", { defaultValue: title });
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip disabled={open} disableHoverablePopup>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  aria-label={label}
                  variant="ghost"
                  size="icon"
                  className="size-(--action-size) snap-start text-muted-foreground"
                />
              }
            />
          }
        >
          <PluginIcon
            entry={entry}
            className="size-[var(--sidebar-icon-size,20px)]"
          />
        </TooltipTrigger>
        <TooltipContent role="tooltip" side="top" sideOffset={7}>
          {label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={title}
        side="top"
        align="start"
        sideOffset={8}
        className="w-[min(21rem,calc(100vw-1rem),var(--available-width))] max-h-[min(76dvh,var(--available-height))] gap-0 overflow-y-auto overscroll-contain p-0"
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

export function FooterActions({
  actions,
}: {
  actions: readonly BuiltinAction[];
}) {
  return (
    <div
      data-chat-list-actions=""
      className="grid min-w-0 shrink-0 snap-y snap-mandatory items-center gap-x-1 overflow-y-auto overscroll-contain border-t px-2.5"
    >
      {actions.map((action) => (
        <FooterAction key={action.entry.manifest.id} {...action} />
      ))}
    </div>
  );
}
