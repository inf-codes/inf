import {
  getLanguagePreference,
  setLanguage,
  useTranslation,
} from "@inf.codes/i18n";
import { PluginSlot } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Check } from "lucide-react";
import { useId } from "react";
import { setTheme, themes, useTheme } from "./theme";

export function General() {
  const { t } = useTranslation("settings");
  const preference = useId();
  const active = useTheme();
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("hint")}</p>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y py-4">
        <Label htmlFor={preference}>{t("language")}</Label>
        <NativeSelect
          id={preference}
          className="[&_select]:min-h-10 sm:[&_select]:min-h-8"
          defaultValue={getLanguagePreference()}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "ru" || value === "en" || value === "system")
              void setLanguage(value);
          }}
        >
          {(["system", "ru", "en"] as const).map((item) => (
            <NativeSelectOption
              key={item}
              value={item}
              lang={item === "system" ? undefined : item}
            >
              {t(item)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-3 text-sm font-medium">{t("appearance")}</legend>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {themes.map((theme) => {
            return (
              <Button
                key={theme}
                variant="ghost"
                aria-pressed={theme === active}
                onClick={() => setTheme(theme)}
                className="h-auto min-w-0 flex-col items-stretch gap-2 rounded-xl p-1 text-[13px] transition-colors"
              >
                <span
                  aria-hidden="true"
                  className="relative flex bg-background aspect-[1.65] w-full overflow-hidden rounded-lg border ring-offset-2 ring-offset-popover in-aria-pressed:ring-1 in-aria-pressed:ring-foreground/65"
                  data-theme-preview={theme}
                >
                  <span className="flex bg-sidebar w-[30%] flex-col gap-1 border-r p-1.5 sm:p-2">
                    <span className="h-1 w-2/3 rounded-full bg-foreground" />
                    <span className="h-1 rounded-full bg-border" />
                    <span className="h-1 w-[85%] rounded-full bg-border" />
                  </span>
                  <span className="flex flex-1 flex-col items-end gap-2 px-[9%] py-[10%]">
                    <span className="h-1/4 w-2/3 rounded-sm bg-border" />
                    <span className="mt-auto h-1/4 w-full rounded-sm border" />
                  </span>
                </span>
                <span className="inline-flex items-center justify-center gap-1 text-xs sm:text-sm">
                  {t(theme)}
                  {theme === active && (
                    <Check className="size-3" aria-hidden="true" />
                  )}
                </span>
              </Button>
            );
          })}
        </div>
      </fieldset>
      <PluginSlot name="general" />
    </div>
  );
}
