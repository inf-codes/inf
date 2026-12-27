import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import { MenuOption } from "@inf.codes/ui/components/menu-motion";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { Check, ChevronDown } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";

type Mode = "off" | "codex";
const key = "inf.codes.voice";

export function createVoiceStore(browser?: {
  readonly localStorage: Pick<Storage, "getItem" | "setItem">;
}) {
  let selected: Mode = "off";
  const listeners = new Set<() => void>();
  try {
    if (browser?.localStorage.getItem(key) === "codex") selected = "codex";
  } catch {
    // Voice capture stays off unless explicitly enabled.
  }

  return {
    get: () => selected,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(value: Mode) {
      if (value === selected) return;
      selected = value;
      try {
        browser?.localStorage.setItem(key, value);
      } catch {
        // Private webviews can still keep the choice for the current session.
      }
      for (const listener of listeners) listener();
    },
  };
}

const voice = createVoiceStore(
  typeof window !== "undefined" ? window : undefined,
);

export function useVoice() {
  return useSyncExternalStore(voice.subscribe, voice.get, () => "off" as const);
}

export function VoiceSettings() {
  const { t } = useTranslation("voice");
  const mode = useVoice();
  const [open, toggle] = useState(false);
  const title = useId();
  const hint = useId();
  const value = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <div className="min-w-[min(100%,13rem)] flex-1">
        <p id={title} className="text-sm font-medium">
          {t("title")}
        </p>
        <p
          id={hint}
          className="mt-1 text-[13px] leading-5 text-muted-foreground"
        >
          {t(mode === "codex" ? "privacy" : "hint")}
        </p>
      </div>
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              className="h-10 w-full justify-between px-3 text-[13px] sm:h-8 sm:w-40"
              aria-labelledby={`${title} ${value}`}
              aria-describedby={hint}
            />
          }
        >
          <span id={value}>{t(mode)}</span>
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 text-muted-foreground"
          />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={4}
          className="w-[min(18rem,calc(100vw-2rem))] gap-0.5"
        >
          <PopoverTitle className="sr-only">{t("title")}</PopoverTitle>
          {(["codex", "off"] as const).map((option) => (
            <MenuOption
              key={option}
              type="button"
              aria-pressed={mode === option}
              className="h-auto min-h-11 w-full justify-between gap-2 px-2 py-1.5 text-left text-[13px] whitespace-normal"
              onClick={() => {
                voice.set(option);
                toggle(false);
              }}
            >
              <span>
                <span className="block leading-4">{t(option)}</span>
                <span className="mt-0.5 block font-normal leading-4 text-muted-foreground">
                  {t(option === "codex" ? "privacy" : "hidden")}
                </span>
              </span>
              {option === mode && (
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
              )}
            </MenuOption>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}
