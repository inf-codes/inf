import { useTranslation } from "@inf.codes/i18n";
import type { ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@inf.codes/ui/components/sheet";
import {
  Bot,
  ChevronDown,
  ListChecks,
  TriangleAlert,
  X,
  Zap,
} from "lucide-react";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { type Delivery, useChatComposer } from "../chats/model";
import { modelNamespace, Picker } from "./picker";

const mobile =
  typeof window !== "undefined"
    ? window.matchMedia("(max-width: 767px)")
    : null;

function watch(notify: () => void) {
  mobile?.addEventListener("change", notify);
  return () => mobile?.removeEventListener("change", notify);
}

export function ModelButton({
  selector,
  showRequest,
  mode,
}: {
  selector: ModelSelector;
  showRequest?: number;
  mode: Delivery["mode"];
}) {
  const { nodeId, id, online, locked } = useChatComposer();
  const { t } = useTranslation(modelNamespace);
  const scope = JSON.stringify([nodeId, id]);
  const { choice, providers, manage, load } = selector;
  const provider = providers.find((item) => item.id === choice?.provider);
  const disabled = !online || locked || mode === "busy";
  const compact = useSyncExternalStore(
    watch,
    () => mobile?.matches ?? false,
    () => false,
  );
  const [menu, open] = useState<string>();
  const [handled, setHandled] = useState(showRequest);
  useLayoutEffect(() => {
    if (showRequest !== handled) {
      setHandled(showRequest);
      if (!disabled) open(scope);
    }
  }, [showRequest, handled, disabled, scope]);

  const label =
    choice?.model || provider?.name || choice?.provider || t("choose");
  const expanded = menu === scope && !disabled;
  useLayoutEffect(() => {
    if (!expanded && menu) open(undefined);
  }, [menu, expanded]);
  const description =
    mode === "blocked"
      ? t("unavailable", { node: nodeId })
      : choice
        ? t("picker", { model: label })
        : t("choose");

  const toggle = (value: boolean) => open(value ? scope : undefined);
  const trigger = (
    <Button
      type="button"
      disabled={disabled}
      variant="ghost"
      size="sm"
      title={description}
      aria-label={description}
      className="h-10 min-w-11 max-w-[min(100%,19rem)] flex-1 justify-start gap-1.5 px-1.5 text-[13px] font-normal text-muted-foreground sm:h-8 sm:flex-initial max-sm:@container"
    >
      {mode === "blocked" ? (
        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      ) : provider?.icon ? (
        provider.icon
      ) : (
        <Bot className="size-4 shrink-0" aria-hidden="true" />
      )}
      <span className="hidden truncate @min-[5rem]:inline sm:inline">
        {label}
      </span>
      {choice?.promptMode === "plan" && (
        <ListChecks className="hidden size-3.5 sm:inline" aria-hidden="true" />
      )}
      {choice?.effort && (
        <span className="hidden truncate text-xs sm:inline">
          {choice.effort}
        </span>
      )}
      {(choice?.serviceTier === "fast" ||
        choice?.serviceTier === "ultrafast") && (
        <Zap className="size-3.5" aria-hidden="true" />
      )}
      <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
    </Button>
  );
  const title = t("pickerTitle", { node: nodeId });
  const content = expanded && (
    <Picker
      key={scope}
      providers={providers}
      nodeId={nodeId}
      load={load}
      choice={choice}
      choose={(next) => {
        selector.choose(next);
        open(undefined);
      }}
      manage={
        manage &&
        (() => {
          open(undefined);
          manage();
        })
      }
    />
  );
  if (compact)
    return (
      <Sheet open={expanded} onOpenChange={toggle}>
        <SheetTrigger render={trigger} />
        <SheetContent
          side="bottom"
          showCloseButton={false}
          initialFocus={false}
          className="max-h-[85dvh] gap-3 overflow-y-auto overscroll-contain rounded-t-xl px-4 pt-3 [&_input]:text-base [&_select]:text-base"
        >
          <div className="flex items-center justify-between gap-2">
            <SheetTitle className="truncate">{title}</SheetTitle>
            <SheetClose
              aria-label={t("close")}
              render={
                <Button
                  type="button"
                  className="size-10"
                  size="icon"
                  variant="ghost"
                />
              }
            >
              <X className="size-4" aria-hidden="true" />
            </SheetClose>
          </div>
          {content}
        </SheetContent>
      </Sheet>
    );
  return (
    <Popover open={expanded} onOpenChange={toggle}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        side="top"
        align="start"
        sideOffset={10}
        initialFocus={false}
        className="w-[min(22rem,calc(100vw-1rem))] max-h-[min(88dvh,var(--available-height))] overflow-y-auto overscroll-contain p-3 pb-0"
      >
        <PopoverTitle className="shrink-0 truncate text-[13px]">
          {title}
        </PopoverTitle>
        {content}
      </PopoverContent>
    </Popover>
  );
}
