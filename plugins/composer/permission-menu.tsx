import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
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
import { useI18n } from "@inf.codes/ui-runtime";
import type { Permission } from "./permissions";

const permissions = [
  {
    value: "read-only",
    label: "Read only",
    short: "Read only",
    detail: "Allow inspection without modifying project files.",
  },
  {
    value: "workspace-write",
    label: "Workspace write",
    short: "Edit",
    detail: "Allow edits in the workspace. Other actions may need approval.",
  },
  {
    value: "auto",
    label: "Automatic review",
    short: "Auto",
    detail: "Allow workspace edits and let Codex review approval requests.",
  },
  {
    value: "full",
    label: "Full access",
    short: "Full",
    detail:
      "Allow commands, network access and edits outside the workspace without approval.",
  },
] as const;
type Props = { value?: Permission; onChange: (next: Permission) => void };

export function PermissionMenu({
  value = "read-only",
  onChange,
  disabled,
  device,
}: Props & { disabled: boolean; device: string }) {
  const { t: tr } = useI18n("ui");
  const active = permissions.find((p) => p.value === value) ?? permissions[0];
  const Glyph =
    value === "full" ? ShieldAlert : value === "auto" ? ShieldCheck : Shield;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={tr(active.label)}
            data-permission={value}
            aria-description={tr(active.detail)}
            title={`${tr("Agent permissions")} · ${tr(active.label)}\n${tr(active.detail)}`}
            className="h-8 w-auto min-w-8 gap-1 rounded-full px-1.5 text-xs text-muted-foreground disabled:pointer-events-auto disabled:opacity-100 data-[permission=auto]:text-warning data-[permission=full]:bg-destructive/10 data-[permission=full]:text-destructive pointer-coarse:h-10 @max-[21rem]/editor:gap-0.5 @max-[21rem]/editor:px-1"
          >
            <Glyph aria-hidden className="size-4 [--icon-fill:0]" />
            {value !== "read-only" && (
              <>
                <span className="hidden @min-[26rem]/editor:inline">
                  {value === "full"
                    ? tr("Full access")
                    : value === "auto"
                      ? tr("Auto review")
                      : tr("Workspace write")}
                </span>
                <span className="text-[11px] @min-[26rem]/editor:hidden">
                  {tr(active.short)}
                </span>
              </>
            )}
          </Button>
        }
      />
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-[min(19rem,calc(100vw-1rem))] max-h-[min(72dvh,var(--available-height))] overscroll-contain p-1.5"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            {tr("Agent permissions")}
            <span className="block truncate font-normal">
              {tr("All Codex chats ·")} {device}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={active.value}
            onValueChange={(key) => {
              const found = permissions.find((item) => item.value === key);
              if (found && !disabled) onChange(found.value);
            }}
          >
            {permissions.map((p) => (
              <DropdownMenuRadioItem
                key={p.value}
                value={p.value}
                closeOnClick
                label={tr(p.label)}
                className="items-start py-2 pl-2 pr-7 text-(length:--text-ui) leading-[1.35] [&>span:last-child]:top-2.5"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    {tr(p.label)}
                    {p.value === "full" && (
                      <ShieldAlert className="size-3.5" aria-hidden />
                    )}
                  </span>
                  <span className="font-normal text-muted-foreground">
                    {tr(p.detail)}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FullAccess({
  device,
  open,
  allow,
  close,
}: {
  device: string;
  open: boolean;
  allow: () => void;
  close: () => void;
}) {
  const { t: tr } = useI18n("ui");
  return (
    <Dialog
      open={open}
      onOpenChange={(shown) => {
        if (!shown) close();
      }}
    >
      <DialogContent>
        <DialogTitle>{tr("Give Codex full access?")}</DialogTitle>
        <p>
          {tr(
            "Codex can run commands, access the network and change files anywhere on",
          )}{" "}
          <strong className="wrap-anywhere">{device}</strong>{" "}
          {tr("without asking.")}
        </p>
        <p>
          {tr(
            "This applies to every message you send from this client in all current and future chats on that computer. It stays on after you restart Inf until you change agent permissions.",
          )}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            {tr("Cancel")}
          </Button>
          <Button type="button" variant="destructive" onClick={allow}>
            {tr("Allow for all chats")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
