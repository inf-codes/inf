import { Button } from "@inf.codes/ui/components/button";
import type { IconComponent } from "@inf.codes/ui/components/icons";
import { Selection } from "@inf.codes/ui/components/selection";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { createContext, memo, useContext } from "react";

// The same contributions stay mounted when the header folds into a disclosure.
export const ToolMenu = createContext<(() => void) | null>(null);

export interface ActivityProps {
  label: string;
  icon: IconComponent;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  compact?: boolean;
}

export const ActivityButton = memo(function ActivityButton({
  label,
  icon: Icon,
  onClick,
  active,
  disabled,
  compact,
}: ActivityProps) {
  const dismiss = useContext(ToolMenu);
  if (dismiss) {
    return (
      <Button
        type="button"
        variant="ghost"
        className="h-auto min-h-11 w-full justify-start gap-3 px-3 py-2 text-left whitespace-normal [overflow-wrap:anywhere] aria-pressed:bg-selection aria-pressed:text-highlight"
        aria-pressed={active}
        disabled={disabled}
        onClick={() => {
          dismiss();
          onClick();
        }}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {label}
      </Button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            aria-label={label}
            aria-pressed={active}
            variant="ghost"
            size="icon"
            className={
              compact
                ? "size-11 shrink-0 text-muted-foreground enabled:hover:text-foreground aria-pressed:bg-selection aria-pressed:text-highlight md:size-8 pointer-coarse:size-11"
                : "relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:text-highlight aria-pressed:hover:text-highlight md:size-10"
            }
            disabled={disabled}
            onClick={onClick}
          >
            {active && !compact && (
              <Selection group="workspace-page" className="bg-selection" />
            )}
            <Icon
              aria-hidden="true"
              className={
                compact
                  ? "size-4"
                  : "size-5 md:size-[18px] motion-safe:transition-transform duration-(--duration-reveal) ease-ui in-aria-pressed:scale-110"
              }
            />
          </Button>
        }
      />
      <TooltipContent side={compact ? "bottom" : "right"} sideOffset={7}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
});
