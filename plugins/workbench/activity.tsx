import { Button } from "@inf.codes/ui/components/button";
import type { IconComponent } from "@inf.codes/ui/components/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { memo } from "react";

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
                ? "size-9 shrink-0 text-muted-foreground enabled:hover:text-foreground md:size-7"
                : "relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:text-primary-foreground aria-pressed:hover:text-primary-foreground md:size-9 md:rounded-lg"
            }
            disabled={disabled}
            onClick={onClick}
          >
            {active && !compact && (
              <span
                aria-hidden="true"
                className="ui-pop pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-primary"
              />
            )}
            <Icon
              aria-hidden="true"
              className={
                compact
                  ? "size-4"
                  : "size-5 md:size-[18px] motion-safe:transition-transform ease-ui in-aria-pressed:scale-110"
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
