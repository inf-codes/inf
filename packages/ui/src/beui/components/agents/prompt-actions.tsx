"use client";

// PromptInput toolbar and command list for native textarea integrations.
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ComponentProps, type ReactNode, useId } from "react";
import { cn } from "../../../lib/utils";
import { EASE_OUT, SPRING_LAYOUT, SPRING_SWAP } from "../../lib/ease";
import { PresenceGate } from "../../lib/presence-gate";
import { Button } from "../motion/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../motion/dropdown-menu";
import {
  MENU_ITEM_CLASS,
  MenuItemHighlight,
} from "../motion/menu/menu-item-highlight";
import { Tooltip } from "../motion/tooltip";
import { ClipResizeFrame } from "./clip-resize-frame";
import type { PromptAction } from "./prompt-input";

export function PromptActions({
  open,
  onOpenChange,
  disabled,
  label,
  actions,
  onAction,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  label: string;
  actions: PromptAction[];
  onAction: (key: string) => void;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <Tooltip content={label} side="top">
        <AddButton
          open={open}
          reduce={reduce}
          disabled={disabled}
          aria-label={label}
        />
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-72 max-w-[calc(100vw-1rem)]"
      >
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.value}
            disabled={action.disabled}
            onSelect={() => onAction(action.value)}
            textValue={
              typeof action.label === "string" ? action.label : undefined
            }
            className="items-start"
          >
            {action.icon && (
              <span aria-hidden="true" className="mt-0.5 flex shrink-0">
                {action.icon}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{action.label}</span>
              {action.description && (
                <span className="block truncate text-xs leading-4 text-muted-foreground">
                  {action.description}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AddButton({
  open,
  reduce,
  ...props
}: ComponentProps<typeof Button> & { open: boolean; reduce: boolean }) {
  return (
    <DropdownMenuTrigger disabled={props.disabled}>
      <Button
        data-slot="prompt-add"
        type="button"
        variant="ghost"
        size="icon"
        {...props}
        className="size-8 shrink-0 rounded-full data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground"
      >
        <motion.span
          aria-hidden="true"
          animate={{ rotate: open ? 45 : 0 }}
          transition={reduce ? { duration: 0 } : SPRING_SWAP}
          className="flex"
        >
          <svg
            aria-hidden="true"
            className="size-4"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="1.5"
          >
            <path d="M3 8h10M8 3v10" />
          </svg>
        </motion.span>
      </Button>
    </DropdownMenuTrigger>
  );
}

type Row = {
  id: string;
  value: string;
  title?: string;
  content: ReactNode;
  pick: () => void;
};
type MatchProps = {
  id: string;
  open: boolean;
  label: string;
  status?: string;
  rows: Row[];
  selected: number;
  glide: boolean;
  hover: (index: number) => void;
};

const enter = { duration: 0.18, ease: EASE_OUT } as const;
const exit = { duration: 0.12, ease: EASE_OUT } as const;
const rowMove = {
  layout: SPRING_LAYOUT,
  opacity: { duration: 0.16, ease: EASE_OUT },
} as const;
const rowExit = { duration: 0.1, ease: EASE_OUT } as const;
const instant = { duration: 0 };

export function PromptMatches({
  open,
  id,
  label,
  status,
  rows,
  selected,
  glide,
  hover,
}: MatchProps) {
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          data-slot="prompt-matches"
          key={label}
          initial={reduce ? false : { opacity: 0, y: 6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{
            opacity: 0,
            y: reduce ? 0 : 4,
            pointerEvents: "none",
            transition: reduce ? instant : exit,
          }}
          transition={reduce ? instant : enter}
          style={{ transformOrigin: "bottom left" }}
          className="absolute inset-x-0 bottom-full z-20 mb-2"
        >
          <PresenceGate>
            {({ gate }) => (
              <div {...gate}>
                <ClipResizeFrame edge="top" contentClassName="p-2">
                  <fieldset
                    id={id}
                    aria-label={label}
                    className="relative min-w-0 max-h-[min(15rem,38dvh)] overflow-y-auto overscroll-contain"
                  >
                    <AnimatePresence initial={false} mode="popLayout">
                      {rows.map((row, index) => (
                        <motion.button
                          key={row.value}
                          layout={reduce ? false : "position"}
                          initial={reduce ? false : { opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{
                            opacity: 0,
                            pointerEvents: "none",
                            transition: reduce ? instant : rowExit,
                          }}
                          transition={reduce ? instant : rowMove}
                          type="button"
                          id={row.id}
                          title={row.title}
                          tabIndex={-1}
                          onPointerMove={(event) => {
                            if (
                              index !== selected &&
                              event.pointerType !== "touch"
                            )
                              hover(index);
                          }}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={row.pick}
                          className={cn(
                            MENU_ITEM_CLASS,
                            "cursor-default gap-2.5 text-foreground",
                          )}
                        >
                          {selected === index && (
                            <MenuItemHighlight
                              layoutId={`${baseId}-command-highlight`}
                              reduce={reduce}
                              instant={!glide}
                            />
                          )}
                          {row.content}
                        </motion.button>
                      ))}
                    </AnimatePresence>
                  </fieldset>
                  {status && (
                    <div
                      role="status"
                      className="px-3 py-2 text-xs text-muted-foreground"
                    >
                      {status}
                    </div>
                  )}
                </ClipResizeFrame>
              </div>
            )}
          </PresenceGate>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
