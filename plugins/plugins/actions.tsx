import { useTranslation } from "@inf.codes/i18n";
import { useSettings } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import { Ellipsis, Settings, Trash2 } from "@inf.codes/ui/components/icons";
import { useRef, useState } from "react";
import type { Result } from "./catalog";
import type { Controls } from "./row";

export function PluginMenu({
  result,
  pending,
  change,
}: Controls & { result: Result }) {
  const { entry, title } = result;
  const { t, i18n } = useTranslation("plugins");
  const { pages, openSettings } = useSettings();
  const settings = pages.filter((page) => page.plugin === entry.manifest.id);
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!("digest" in entry)) return null;
  const removable =
    !entry.required && entry.digest && entry.status !== "available";
  const disabled = pending !== null || !entry.sources.length;
  if (!removable && !settings.length) return null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={trigger}
              variant="ghost"
              size="icon-sm"
              aria-label={t("actions", { name: title })}
              className="text-muted-foreground pointer-coarse:size-11"
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent
          align="end"
          className="w-max min-w-40 max-w-[min(20rem,calc(100vw-1rem))] p-1.5"
        >
          {settings.map((page) => (
            <DropdownMenuItem
              key={page.key}
              className="min-h-8 text-(length:--text-ui) [overflow-wrap:anywhere] pointer-coarse:min-h-11"
              onClick={() => openSettings(page.plugin, page.id)}
            >
              <Settings aria-hidden="true" />
              {t("openSettings", {
                name: page.title[i18n.language === "ru" ? "ru" : "en"],
              })}
            </DropdownMenuItem>
          ))}
          {removable && (
            <DropdownMenuItem
              disabled={disabled}
              variant="destructive"
              className="min-h-8 text-(length:--text-ui) pointer-coarse:min-h-11"
              onClick={() => setConfirm(true)}
            >
              <Trash2 aria-hidden="true" />
              {t("uninstall")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {removable && (
        <Dialog open={confirm} onOpenChange={setConfirm}>
          <DialogContent
            finalFocus={trigger}
            showCloseButton={false}
            className="max-h-[85dvh] overflow-y-auto overscroll-contain border border-transparent p-5 motion-reduce:animate-none"
          >
            <DialogHeader>
              <DialogTitle className="leading-snug [overflow-wrap:anywhere]">
                {t("confirm", { name: title })}
              </DialogTitle>
              <DialogDescription>{t("consequence")}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose
                render={
                  <Button variant="outline" className="min-h-11 sm:min-h-8" />
                }
              >
                {t("cancel")}
              </DialogClose>
              <DialogClose
                disabled={disabled}
                render={
                  <Button
                    variant="destructive"
                    className="min-h-11 sm:min-h-8"
                  />
                }
                onClick={() => change(entry, "uninstall")}
              >
                {t("uninstall")}
              </DialogClose>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
