import { useTranslation } from "@inf.codes/i18n";
import { PluginSlot } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Ellipsis } from "@inf.codes/ui/components/icons";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ToolMenu } from "./activity";

export function ChatTools({ compact }: { compact: boolean }) {
  const { t } = useTranslation("workbench");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const dismiss = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    if (!compact) {
      setOpen(false);
      return;
    }
    const outside = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || root.current?.contains(target))
        return;
      // Nested plugin menus and confirmation dialogs live in portals.
      if (!target.closest('[role="menu"], [role="dialog"]')) setOpen(false);
    };
    const close = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        event.target instanceof Node &&
        root.current?.contains(event.target)
      ) {
        event.preventDefault();
        dismiss();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", close);
    };
  }, [open, compact, dismiss]);

  return (
    <div
      ref={root}
      className="relative shrink-0 [&:has(>fieldset:empty)]:hidden"
    >
      {compact && (
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 text-muted-foreground aria-expanded:bg-selection aria-expanded:text-highlight"
          aria-label={t("chatActions")}
          aria-expanded={open}
          aria-controls={id}
          data-chat-tools-trigger=""
          onClick={() => setOpen(!open)}
        >
          <Ellipsis className="size-5" aria-hidden="true" />
        </Button>
      )}
      <fieldset
        id={id}
        aria-label={t("chatActions")}
        hidden={compact && !open}
        className={
          compact
            ? "ui-reveal absolute top-full right-0 max-h-[calc(100dvh-120px)] w-[min(19rem,calc(100vw-16px))] min-w-0 overflow-y-auto rounded-2xl bg-popover p-2 text-popover-foreground shadow-floating [&:not([hidden])]:flex flex-col [&>*]:shrink-0"
            : "flex items-center gap-1"
        }
      >
        <ToolMenu value={compact && open ? dismiss : null}>
          <PluginSlot name="tools" />
        </ToolMenu>
      </fieldset>
    </div>
  );
}
