import { useTranslation } from "@inf.codes/i18n";
import type { ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import {
  Bot,
  ChevronDown,
  TriangleAlert,
  X,
  Zap,
} from "@inf.codes/ui/components/icons";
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
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Delivery, useChatComposer } from "../chats/model";
import { useComputers } from "../devices/display";
import { modelLabel, reasoningBars, reasoningName } from "./models";
import { modelNamespace, Picker } from "./picker";

const mobile =
  typeof window !== "undefined"
    ? window.matchMedia("(max-width: 767px)")
    : null;

function watch(notify: () => void) {
  mobile?.addEventListener("change", notify);
  return () => mobile?.removeEventListener("change", notify);
}

export function ModelIndicators({
  effort,
  tier,
}: {
  effort?: string;
  tier?: string;
}) {
  const bars = effort ? reasoningBars(effort) : undefined;
  const fast = tier === "fast" || tier === "ultrafast";
  if (bars === undefined && !fast) return null;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center gap-1 @max-[26rem]/editor:hidden @min-[34rem]/editor:hidden"
    >
      {(bars !== undefined || !effort) && (
        <span
          className="inline-flex h-3 items-end gap-px"
          data-effort-bars={bars ?? "auto"}
        >
          {[1, 2, 3, 4, 5, 6].map((level) => (
            <span
              key={level}
              className="w-[2px] rounded-sm bg-current transition-opacity duration-100 motion-reduce:transition-none"
              style={{
                height: level * 2,
                opacity: level <= (bars ?? 0) ? 1 : 0.25,
              }}
            />
          ))}
        </span>
      )}
      {fast && (
        <Zap
          data-speed={tier}
          className="size-3.5 data-[speed=ultrafast]:[--icon-fill:0.72]"
        />
      )}
    </span>
  );
}

export const ModelButton = memo(function ModelButton({
  selector,
  showRequest,
  mode,
}: {
  selector: ModelSelector;
  showRequest?: number;
  mode: Delivery["mode"];
}) {
  const { nodeId, id, online, locked, projectId } = useChatComposer();
  const { t } = useTranslation(modelNamespace);
  const computer = useComputers();
  const scope = JSON.stringify([nodeId, id, projectId]);
  const search = useRef<HTMLInputElement>(null);
  const [pane, setPane] = useState<HTMLElement>();
  const bindTrigger = useCallback((button: HTMLButtonElement | null) => {
    // The portal spans the WebView, but the chat already excludes the system bar.
    setPane(
      button?.closest<HTMLElement>("[data-mobile-app] main") ?? undefined,
    );
  }, []);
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

  const label = modelLabel(choice, provider) || t("choose");
  const extra = [
    choice?.effort,
    choice?.serviceTier === "default" ? undefined : choice?.serviceTier,
  ]
    .map((value) => value && reasoningName(value))
    .filter(Boolean)
    .join(" ");
  const expanded = menu === scope && !disabled;
  useLayoutEffect(() => {
    if (!expanded && menu) open(undefined);
  }, [menu, expanded]);
  const description =
    mode === "blocked"
      ? `${label} · ${t("unavailable", { node: computer(nodeId).label })}`
      : choice
        ? t("picker", { model: label })
        : t("choose");

  const details = [extra, choice?.promptMode === "plan" && t("plan")]
    .filter(Boolean)
    .join(" · ");
  const accessibleName = [description, details].filter(Boolean).join(" · ");
  const toggle = (value: boolean) => open(value ? scope : undefined);
  const trigger = (
    <Button
      type="button"
      disabled={disabled}
      variant="ghost"
      size="sm"
      data-chat-model=""
      title={accessibleName}
      aria-label={accessibleName}
      className="h-8 min-w-9 max-w-[22rem] shrink gap-1 px-1.5 text-(length:--text-ui) font-medium text-muted-foreground disabled:opacity-100 pointer-coarse:h-10 @max-[26rem]/editor:gap-0.5 @max-[26rem]/editor:px-0"
    >
      {mode === "blocked" ? (
        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <span className="shrink-0 @max-[21rem]/editor:hidden">
          {provider?.icon ?? <Bot className="size-4" aria-hidden="true" />}
        </span>
      )}
      <span className="truncate text-foreground/90">{label}</span>
      {details && (
        <span className="hidden truncate @min-[34rem]/editor:inline">
          {details}
        </span>
      )}
      <ModelIndicators effort={choice?.effort} tier={choice?.serviceTier} />
      <ChevronDown
        className={
          disabled
            ? "size-3 shrink-0 @max-[26rem]/editor:hidden"
            : "size-3 shrink-0"
        }
        aria-hidden="true"
      />
    </Button>
  );
  // Switching between running chats only needs the model label. Avoid
  // mounting a portal, focus manager and anchor for a disabled button.
  if (disabled) return trigger;
  const title = t("pickerTitle", { node: computer(nodeId).label });
  const content = (
    <Picker
      providers={providers}
      nodeId={nodeId}
      load={load}
      choice={choice}
      inputRef={search}
      adjust={selector.choose}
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
      <Sheet key={scope} open={expanded} onOpenChange={toggle}>
        <SheetTrigger render={trigger} />
        <SheetContent
          side="bottom"
          showCloseButton={false}
          initialFocus={false}
          className="max-h-[85dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-2xl bg-popover pb-[env(safe-area-inset-bottom)] in-data-[vertical-bar=left]:ml-(--bar-inset) in-data-[vertical-bar=right]:mr-(--bar-inset)"
        >
          <div className="flex items-center justify-between gap-2 border-b px-3">
            <SheetTitle className="truncate text-(length:--text-ui)">
              {title}
            </SheetTitle>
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
    <Popover key={scope} open={expanded} onOpenChange={toggle}>
      <PopoverTrigger ref={bindTrigger} render={trigger} />
      <PopoverContent
        side="top"
        align={pane ? "center" : "start"}
        collisionBoundary={pane}
        collisionAvoidance={{ align: "shift" }}
        sideOffset={10}
        initialFocus={search}
        className="w-[min(26rem,calc(100vw-1rem),var(--available-width))] max-h-[min(88dvh,var(--available-height))] gap-0 overflow-hidden p-0"
      >
        <PopoverTitle className="sr-only">{title}</PopoverTitle>
        {content}
      </PopoverContent>
    </Popover>
  );
});
