import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useSettings } from "@inf.codes/plugin-sdk";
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
import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useChatComposer } from "../chats/model";
import { ProviderIcon } from "./icons";
import {
  type Choice,
  mode,
  readProviders,
  readTurn,
  sendAction,
} from "./model";
import { Picker } from "./picker";
import { setDefault, useDefault } from "./preferences";
import { selectMachine } from "./settings";

const mobile =
  typeof window !== "undefined"
    ? window.matchMedia("(max-width: 767px)")
    : null;
function watch(notify: () => void) {
  mobile?.addEventListener("change", notify);
  return () => mobile?.removeEventListener("change", notify);
}

interface Override {
  turnId?: string;
  choice: Choice | null;
}

export function selection(
  id: string | undefined,
  current: { id: string; choice: Choice } | undefined,
  override: Override | undefined,
  defaultChoice: Choice | null,
) {
  if (!id) return defaultChoice;
  if (override && override.turnId === current?.id) return override.choice;
  return current?.choice ?? null;
}

export function ProviderButton({ state, dispatch }: PluginContext) {
  const { nodeId, id, online, locked, bind } = useChatComposer();
  const { t } = useTranslation("providers");
  const { openSettings } = useSettings();
  const preferred = useDefault(nodeId);
  const scope = JSON.stringify([nodeId, id]);
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const turn = useMemo(() => readTurn(state, nodeId, id), [state, nodeId, id]);
  const compact = useSyncExternalStore(
    watch,
    () => mobile?.matches ?? false,
    () => false,
  );
  const [menu, open] = useState<string>();
  const providers = readProviders(state, nodeId);
  const choice = selection(id, turn, overrides[scope], preferred);
  const provider = providers.find((item) => item.id === choice?.provider);
  const status = mode(choice, provider, turn);
  const disabled = !online || locked || status === "busy";

  useLayoutEffect(() => {
    if (!choice && status === "send") return;
    return bind({
      mode: status,
      action: choice
        ? (chat, text) => sendAction(choice, chat, text)
        : undefined,
      created: (chat) => {
        // Pin the original provider even if the second RPC fails after create.
        const key = JSON.stringify([nodeId, chat]);
        setOverrides((previous) => ({ ...previous, [key]: { choice } }));
      },
    });
  }, [bind, choice, status, nodeId]);

  function choose(next: Choice | null) {
    if (disabled) return;
    if (id)
      setOverrides((previous) => ({
        ...previous,
        [scope]: { turnId: turn?.id, choice: next },
      }));
    else setDefault(nodeId, next);
    open(undefined);
  }
  const label =
    choice?.model || provider?.name || choice?.provider || t("choose");
  const expanded = menu === scope && !disabled;
  useLayoutEffect(() => {
    if (!expanded && menu) open(undefined);
  }, [menu, expanded]);
  const description =
    status === "blocked"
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
      {status === "blocked" ? (
        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      ) : provider ? (
        <ProviderIcon provider={provider} />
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
      dispatch={dispatch}
      choice={choice}
      onChoose={choose}
      manage={() => {
        open(undefined);
        selectMachine(nodeId);
        openSettings("providers", "models");
      }}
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
