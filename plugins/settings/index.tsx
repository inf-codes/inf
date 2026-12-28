import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  SettingsContent,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Blocks,
  Settings as Gear,
  Palette,
  SlidersHorizontal,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { Selection } from "@inf.codes/ui/components/selection";
import { useCallback, useEffect } from "react";
import { ActivityButton } from "../workbench/activity";
import { Appearance } from "./appearance";
import { General } from "./general";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { ThemeBlock } from "./theme-block";
import { UpdateIndicator } from "./updates";

function SettingsButton() {
  const { t } = useTranslation("settings");
  const { active, pages, openSettings } = useSettings();
  const first = pages[0];
  const open = useCallback(() => {
    if (first) openSettings(first.plugin, first.id);
  }, [first, openSettings]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.code === "Comma" &&
        !event.isComposing &&
        !event.altKey &&
        !event.shiftKey &&
        !event.defaultPrevented &&
        !document.querySelector('[role="dialog"]')
      ) {
        event.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  return (
    <>
      <UpdateIndicator />
      <ActivityButton
        label={t("title")}
        icon={Gear}
        active={!!active}
        onClick={open}
      />
    </>
  );
}

function Title() {
  const { t } = useTranslation("settings");
  return (
    <h1
      className="truncate text-(length:--text-ui) font-medium"
      data-tauri-drag-region=""
    >
      {t("title")}
    </h1>
  );
}

function Settings() {
  const { t, i18n } = useTranslation("settings");
  const lang = i18n.language === "ru" ? "ru" : "en";
  const { active, pages, openSettings } = useSettings();
  if (!active) return null;
  return (
    <>
      <nav
        aria-label={t("section")}
        className="workspace-sidebar gap-1 overflow-y-auto p-3 max-md:hidden"
      >
        {pages.map((page, index) => (
          <div key={page.key}>
            {!page.order && !!pages[index - 1]?.order && (
              <h3 className="mt-5 mb-2 px-3 text-xs font-semibold text-muted-foreground">
                {t("pluginPages")}
              </h3>
            )}
            <Button
              className="relative isolate h-10 w-full justify-start gap-3 px-3 text-sm font-normal text-muted-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
              aria-current={page.key === active.key ? "page" : undefined}
              onClick={() => openSettings(page.plugin, page.id)}
              variant="ghost"
            >
              {page.key === active.key && <Selection group="settings-page" />}
              {page.icon ?? <Blocks className="size-4" aria-hidden="true" />}
              <span className="truncate">{page.title[lang]}</span>
            </Button>
          </div>
        ))}
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
        <div className="border-b p-3 md:hidden">
          <SelectField
            aria-label={t("section")}
            value={active.key}
            className="h-10 w-full"
            onValueChange={(value) => {
              const item = pages.find((page) => page.key === value);
              if (item) openSettings(item.plugin, item.id);
            }}
            items={pages.map((page) => ({
              value: page.key,
              label: page.title[lang],
              icon: page.icon,
            }))}
          />
        </div>
        <div
          key={active.key}
          data-list-viewport=""
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain has-[[data-virtual-row]]:[overflow-anchor:none]"
        >
          {/* Keep 8px of the bottom spacing outside the reveal. Its 6px
              translation would otherwise change scrollHeight without a resize. */}
          <div className="ui-reveal mx-auto mb-2 flex w-full max-w-3xl flex-col gap-5 p-4 pb-8 text-sm [overflow-wrap:anywhere] sm:p-6 sm:pb-4 md:gap-6 lg:p-10 lg:pb-8">
            <h2 className="ui-title max-md:sr-only">{active.title[lang]}</h2>
            <SettingsContent fallback={<p role="alert">{t("failed")}</p>} />
          </div>
        </div>
      </main>
    </>
  );
}

export default {
  id: "settings",
  slot: "activityBar.footer",
  Component: SettingsButton,
  contributions: {
    "page.settings": Settings,
    "title.settings": Title,
    "chat-renderer.blocks": ThemeBlock,
  },
  settings: [
    {
      id: "general",
      order: 2,
      title: { ru: ru.general, en: en.general },
      icon: <SlidersHorizontal aria-hidden="true" />,
      Component: General,
    },
    {
      id: "appearance",
      order: 3,
      title: { ru: ru.appearance, en: en.appearance },
      icon: <Palette aria-hidden="true" />,
      Component: Appearance,
    },
  ],
} satisfies Plugin;
