import {
  getLanguagePreference,
  setLanguage,
  useTranslation,
} from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Check, Languages } from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  setReducedMotion,
  useMotionPreference,
  useSystemReducedMotion,
} from "@inf.codes/ui/hooks/use-reduced-motion";
import { useId } from "react";
import { CodeSchemePicker } from "./code-scheme";
import { ThemeLibrary } from "./editor";
import { setTheme, themes, useSelection, useTheme } from "./theme";

function ThemePicker() {
  const { t } = useTranslation("settings");
  const active = useSelection();
  return (
    <fieldset className="min-w-0">
      <legend className="ui-heading mb-3">{t("theme")}</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] gap-2 sm:gap-3">
        {themes.map((theme) => (
          <Button
            key={theme}
            variant="ghost"
            aria-pressed={theme === active}
            onClick={() => setTheme(theme)}
            className="ui-card h-auto min-w-0 flex-col items-stretch gap-1.5 rounded-xl border-0 p-1.5 hover:bg-muted aria-pressed:bg-selection aria-pressed:text-highlight"
          >
            <span
              aria-hidden="true"
              data-theme-preview={theme}
              className="flex h-14 items-center justify-center rounded-lg bg-background text-foreground sm:h-20"
            >
              <span className="inf-mark w-7" />
            </span>
            <span className="flex min-w-0 flex-wrap items-center justify-between gap-1 px-1 pb-0.5 text-xs whitespace-normal sm:px-2 sm:text-sm">
              {t(theme)}
              {theme === active && (
                <Check className="ui-pop size-3.5" aria-hidden="true" />
              )}
            </span>
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

function DisplayPreferences() {
  const { t } = useTranslation("settings");
  const theme = useTheme();
  const automatic = useSelection() === "system";
  const reduced = useMotionPreference();
  const required = useSystemReducedMotion();
  const automaticId = useId();
  const motionId = useId();
  const description = useId();
  return (
    <div className="ui-group @container">
      <label htmlFor={automaticId} className="ui-row cursor-pointer">
        <span className="text-sm font-medium">{t("systemTheme")}</span>
        <Switch
          id={automaticId}
          checked={automatic}
          onCheckedChange={(on) => setTheme(on ? "system" : theme)}
        />
      </label>
      <label htmlFor={motionId} className="ui-row cursor-pointer">
        <span className="min-w-0 basis-40 flex-1">
          <span className="block text-sm font-medium">{t("reduceMotion")}</span>
          <span id={description} className="ui-hint mt-1 block">
            {t(required ? "motionRequired" : "motionHint")}
          </span>
        </span>
        <Switch
          id={motionId}
          checked={reduced}
          disabled={required}
          aria-label={t("reduceMotion")}
          aria-describedby={description}
          onCheckedChange={setReducedMotion}
        />
      </label>
    </div>
  );
}

export function Appearance(context: PluginContext) {
  const { t } = useTranslation("settings");
  const preference = useId();
  return (
    <>
      <p className="ui-hint md:-mt-3">{t("hint")}</p>
      <ThemePicker />
      <DisplayPreferences />
      <ThemeLibrary {...context} />
      <CodeSchemePicker />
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
          <SelectField
            aria-labelledby={preference}
            className="w-full @min-[20rem]:w-36"
            value={getLanguagePreference()}
            onValueChange={(value) => void setLanguage(value)}
            items={(["system", "ru", "en"] as const).map((item) => ({
              value: item,
              label: t(item),
              lang: item === "system" ? undefined : item,
            }))}
          />
        </div>
      </div>
    </>
  );
}
