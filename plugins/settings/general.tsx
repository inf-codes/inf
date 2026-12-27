import {
  getLanguagePreference,
  setLanguage,
  useTranslation,
} from "@inf.codes/i18n";
import { PluginSlot } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Label } from "@inf.codes/ui/components/label";
import { Segmented } from "@inf.codes/ui/components/segmented";
import { Switch } from "@inf.codes/ui/components/switch";
import { Check, Languages, Trash2 } from "lucide-react";
import { useId } from "react";
import { confirmation, useDeleteConfirmation } from "../chat-list/confirmation";
import { setTheme, themes, useTheme } from "./theme";
import { UpdateSettings } from "./updates";

function Appearance() {
  const { t } = useTranslation("settings");
  const active = useTheme();
  return (
    <fieldset className="min-w-0">
      <legend className="ui-heading mb-3">{t("appearance")}</legend>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {themes.map((theme) => (
          <Button
            key={theme}
            variant="ghost"
            aria-pressed={theme === active}
            onClick={() => setTheme(theme)}
            className="group/theme ui-card h-auto min-w-0 flex-col items-stretch gap-0 overflow-hidden rounded-xl border-border p-0 hover:border-foreground/35 hover:bg-card aria-pressed:border-foreground aria-pressed:ring-1 aria-pressed:ring-foreground"
          >
            <span
              aria-hidden="true"
              className="flex aspect-[1.85] w-full bg-background"
              data-theme-preview={theme}
            >
              <span className="flex w-[30%] flex-col gap-[7%] border-r bg-sidebar p-[5%]">
                <span className="inf-mark mb-[12%] w-1/2 text-foreground" />
                <span className="h-[6%] rounded-full bg-muted-foreground" />
                <span className="h-[6%] w-4/5 rounded-full bg-accent" />
                <span className="h-[6%] rounded-full bg-accent" />
              </span>
              <span className="flex flex-1 flex-col items-start gap-[8%] p-[7%]">
                <span className="h-1/5 w-3/5 self-end rounded-md bg-accent" />
                <span className="h-[5%] w-4/5 rounded-full bg-muted-foreground" />
                <span className="h-[5%] w-1/2 rounded-full bg-muted-foreground" />
                <span className="mt-auto flex h-[30%] w-full items-center justify-end rounded-md border border-input bg-card pr-[4%]">
                  <span className="aspect-square h-1/2 rounded-full bg-foreground" />
                </span>
              </span>
            </span>
            <span className="flex items-center justify-between gap-1 border-t px-2 py-2 text-xs sm:px-3 sm:py-2.5 sm:text-sm">
              {t(theme)}
              <span className="grid size-3.5 shrink-0 place-items-center rounded-full border border-foreground/30 group-aria-pressed/theme:bg-primary sm:size-4">
                {theme === active && (
                  <Check
                    className="ui-pop size-2.5 text-primary-foreground sm:size-3"
                    strokeWidth={3}
                    aria-hidden="true"
                  />
                )}
              </span>
            </span>
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

export function General() {
  const { t } = useTranslation("settings");
  const preference = useId();
  const askId = useId();
  const ask = useDeleteConfirmation();
  return (
    <>
      <p className="ui-hint md:-mt-3">{t("hint")}</p>
      <Appearance />
      <div className="ui-group @container">
        <div className="ui-row">
          <span
            id={preference}
            className="flex items-center gap-2.5 text-sm font-medium"
          >
            <Languages
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
            {t("language")}
          </span>
          <Segmented
            labelledBy={preference}
            value={getLanguagePreference()}
            onValueChange={(value) => void setLanguage(value)}
            items={(["system", "ru", "en"] as const).map((item) => ({
              value: item,
              label: t(item),
              lang: item === "system" ? undefined : item,
            }))}
          />
        </div>
        <Label
          htmlFor={askId}
          className="ui-row cursor-pointer flex-nowrap leading-5"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <Trash2
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {t("confirmDelete")}
          </span>
          <Switch id={askId} checked={ask} onCheckedChange={confirmation.set} />
        </Label>
      </div>
      <UpdateSettings />
      <PluginSlot name="general" />
    </>
  );
}
