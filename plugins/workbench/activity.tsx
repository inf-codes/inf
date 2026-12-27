import { Button } from "@inf.codes/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import type { LucideIcon } from "lucide-react";

export interface ActivityProps {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  compact?: boolean;
}

export function ActivityButton({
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
                : "relative flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors enabled:hover:bg-foreground/10 enabled:hover:text-foreground aria-pressed:bg-foreground/15 aria-pressed:text-foreground md:size-8 md:rounded-md"
            }
            disabled={disabled}
            onClick={onClick}
          >
            <Icon
              aria-hidden="true"
              strokeWidth={1.65}
              className={compact ? "size-4" : "size-[19px] md:size-4"}
            />
          </Button>
        }
      />
      <TooltipContent side={compact ? "bottom" : "right"} sideOffset={7}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
