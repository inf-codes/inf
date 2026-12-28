import {
  getLanguagePreference,
  setLanguage,
  useTranslation,
} from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { SelectField } from "@inf.codes/ui/components/select";
import { Check, Languages } from "lucide-react";
import { useId } from "react";
import { CodeSchemePicker } from "./code-scheme";
import { ThemeLibrary } from "./editor";
import { Preview } from "./preview";
import { setTheme, themes, useSelection } from "./theme";

function ThemePicker() {
  const { t } = useTranslation("settings");
  const active = useSelection();
  return (
    <fieldset className="min-w-0">
      <legend className="ui-heading mb-3">{t("theme")}</legend>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {themes.map((theme) => (
          <Button
            key={theme}
            variant="ghost"
            aria-pressed={theme === active}
            onClick={() => setTheme(theme)}
            className="group/theme ui-card h-auto min-w-0 flex-col items-stretch gap-0 overflow-hidden rounded-xl border-border p-0 hover:border-foreground/35 hover:bg-card aria-pressed:border-foreground aria-pressed:ring-1 aria-pressed:ring-foreground"
          >
            <Preview theme={theme} />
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

export function Appearance(context: PluginContext) {
  const { t } = useTranslation("settings");
  const preference = useId();
  return (
    <>
      <p className="ui-hint md:-mt-3">{t("hint")}</p>
      <ThemePicker />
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
