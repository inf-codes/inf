import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  SettingsContent,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Blocks, Settings as Gear, SlidersHorizontal } from "lucide-react";
import { useEffect } from "react";
import { ActivityButton } from "../workbench/activity";
import { General } from "./general";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

function SettingsButton() {
  const { t } = useTranslation("settings");
  const { active, openSettings } = useSettings();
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
        openSettings("settings", "general");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [openSettings]);
  return (
    <ActivityButton
      label={t("title")}
      icon={Gear}
      active={active?.plugin === "settings"}
      onClick={() => openSettings("settings", "general")}
    />
  );
}

function Title() {
  const { t } = useTranslation("settings");
  return (
    <h1 className="truncate text-[13px] font-medium" data-tauri-drag-region="">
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
        className="workspace-sidebar gap-0.5 overflow-y-auto p-2.5 max-md:hidden"
      >
        {pages.map((page, index) => (
          <div key={page.key}>
            {!page.order && !!pages[index - 1]?.order && (
              <h3 className="mt-4 mb-1 px-2.5 text-xs font-medium text-muted-foreground">
                {t("pluginPages")}
              </h3>
            )}
            <Button
              className="h-9 w-full justify-start gap-2.5 px-2.5 text-[13px] font-normal text-muted-foreground transition-colors aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground"
              aria-current={page.key === active.key ? "page" : undefined}
              onClick={() => openSettings(page.plugin, page.id)}
              variant="ghost"
            >
              {page.icon ?? <Blocks className="size-4" aria-hidden="true" />}
              <span className="truncate">{page.title[lang]}</span>
            </Button>
          </div>
        ))}
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="border-b p-3 md:hidden">
          <NativeSelect
            aria-label={t("section")}
            value={active.key}
            className="w-full [&>select]:h-10 [&>select]:truncate"
            onChange={(e) => {
              const item = pages.find(
                (page) => page.key === e.currentTarget.value,
              );
              if (item) openSettings(item.plugin, item.id);
            }}
          >
            {pages.map((page) => (
              <NativeSelectOption key={page.key} value={page.key}>
                {page.title[lang]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div
          key={active.key}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto flex max-w-[46rem] flex-col gap-5 p-5 md:px-10 md:py-12">
            <h2 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">
              {active.title[lang]}
            </h2>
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
  contributions: { "page.settings": Settings, "title.settings": Title },
  settings: [
    {
      id: "general",
      order: 1,
      title: { ru: ru.general, en: en.general },
      icon: <SlidersHorizontal aria-hidden="true" />,
      Component: General,
    },
  ],
} satisfies Plugin;
