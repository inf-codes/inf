import { useTranslation } from "@inf.codes/i18n";
import type { ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "@inf.codes/ui/components/icons";
import { memo } from "react";

export const PermissionMenu = memo(function PermissionMenu({
  selector,
  disabled,
}: {
  selector: ModelSelector;
  disabled: boolean;
}) {
  const { t } = useTranslation("chat-composer");
  const provider = selector.providers.find(
    (agent) => agent.id === selector.choice?.provider,
  );
  const modes = provider?.permissionModes;
  if (
    !provider ||
    !modes?.length ||
    !selector.setPermissionMode ||
    !modes.includes("accept-edits")
  )
    return null;
  const mode = selector.permissionMode ?? "accept-edits";
  const Icon =
    mode === "full" ? ShieldAlert : mode === "auto" ? ShieldCheck : Shield;
  const label = t(`access.${mode}.title`);
  const title = t("permissionMode");
  return (
    <DropdownMenu key={provider.id}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-permission={mode}
            aria-label={`${title} · ${label}`}
            aria-description={t(`access.${mode}.detail`)}
            title={`${title} · ${label}\n${t(`access.${mode}.detail`)}`}
            className="h-8 w-auto min-w-8 gap-1 rounded-full px-1.5 text-xs text-muted-foreground disabled:pointer-events-auto disabled:opacity-100 data-[permission=auto]:text-warning data-[permission=full]:bg-destructive/10 data-[permission=full]:text-destructive pointer-coarse:h-10 @max-[21rem]/editor:gap-0.5 @max-[21rem]/editor:px-1"
          >
            <Icon aria-hidden="true" className="size-4 [--icon-fill:0]" />
            {mode !== "accept-edits" && (
              <>
                <span className="hidden @min-[26rem]/editor:inline">
                  {label}
                </span>
                <span className="text-[11px] @min-[26rem]/editor:hidden">
                  {t(`access.${mode}.short`)}
                </span>
              </>
            )}
          </Button>
        }
      />
      <DropdownMenuContent
        side="top"
        sideOffset={8}
        align="start"
        className="w-[min(19rem,calc(100vw-1rem))] max-h-[min(72dvh,var(--available-height))] overscroll-contain p-1.5"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            {title}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(next) => {
              const value = modes.find((value) => value === next);
              if (!disabled && value) selector.setPermissionMode?.(value);
            }}
          >
            {modes.map((value) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                closeOnClick
                label={t(`access.${value}.title`)}
                className="items-start py-2 pl-2 pr-7 text-(length:--text-ui) leading-[1.35] [&>span:last-child]:top-2.5"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    {t(`access.${value}.title`)}
                    {value === "full" && (
                      <ShieldAlert className="size-3.5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="font-normal text-muted-foreground">
                    {t(`access.${value}.detail`)}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
