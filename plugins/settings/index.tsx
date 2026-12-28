import { useTranslation } from "@inf.codes/i18n";
import {
  navigateTo,
  type Plugin,
  SettingsContent,
  useRoute,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Blocks,
  ChevronRight,
  Settings as Gear,
  Palette,
  SlidersHorizontal,
} from "@inf.codes/ui/components/icons";
import { Selection } from "@inf.codes/ui/components/selection";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { Appearance } from "./appearance";
import { General } from "./general";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { ThemeBlock } from "./theme-block";
import { UpdateIndicator } from "./updates";

function SettingsButton() {
  const { t } = useTranslation("settings");
  const { active, pages, openSettings } = useSettings();
  const { small } = useWorkbench();
  const first = pages[0];
  const open = useCallback(() => {
    if (small) navigateTo("/settings");
    else if (first) openSettings(first.plugin, first.id);
  }, [first, openSettings, small]);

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
  const { small } = useWorkbench();
  const route = useRoute();
  const list = small && route === "/settings";
  const nav = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const last = useRef<string | null>(null);
  const fromList = useRef(false);

  // The list stays mounted so Back preserves the exact scroll position.
  // Return keyboard focus to the originating row, also for deep links.
  useLayoutEffect(() => {
    if (!active) return;
    if (list) {
      fromList.current = true;
      const row = Array.from(
        nav.current?.querySelectorAll("button") ?? [],
      ).find((button) => button.dataset.page === last.current);
      if (row) {
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "nearest" });
      }
    } else {
      // A width change alone must not interrupt a field or an open picker.
      if (small && (fromList.current || last.current !== active.key))
        title.current?.focus({ preventScroll: true });
      fromList.current = false;
      last.current = active.key;
    }
  }, [active, list, small]);

  if (!active) return null;
  return (
    <>
      <nav
        ref={nav}
        aria-label={t("section")}
        hidden={!!small && !list}
        className={
          small
            ? "ui-page-back @container min-h-0 flex-1 overflow-y-auto bg-canvas p-[12px]"
            : "workspace-sidebar gap-1 overflow-y-auto p-3"
        }
      >
        {pages.map((page, index) => {
          const selected = !list && page.key === active.key;
          return (
            <div key={page.key}>
              {!page.order && !!pages[index - 1]?.order && (
                <h3 className="mt-5 mb-2 px-3 text-xs font-medium text-muted-foreground">
                  {t("pluginPages")}
                </h3>
              )}
              <Button
                data-page={page.key}
                className="relative isolate h-auto min-h-10 w-full justify-start gap-2 rounded-lg px-3 py-2 text-left text-sm font-normal whitespace-normal text-muted-foreground aria-[current=page]:font-semibold aria-[current=page]:text-highlight max-md:my-1 max-md:min-h-[48px] max-md:bg-card max-md:px-[12px] max-md:text-foreground max-md:hover:bg-muted max-md:[&_svg]:size-[18px] max-md:gap-[8px]"
                aria-current={selected ? "page" : undefined}
                onClick={() => openSettings(page.plugin, page.id)}
                variant="ghost"
              >
                {selected && (
                  <Selection group="settings-page" className="bg-selection" />
                )}
                {page.icon ?? <Blocks className="size-4" aria-hidden="true" />}
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {page.title[lang]}
                </span>
                {small && (
                  <ChevronRight
                    className="size-[18px] text-muted-foreground @max-[16rem]:hidden"
                    aria-hidden="true"
                  />
                )}
              </Button>
            </div>
          );
        })}
      </nav>
      {!list && (
        <main
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas"
          aria-labelledby="settings-title"
        >
          <div
            key={active.key}
            data-list-viewport=""
            className="min-h-0 flex-1 scroll-py-3 overflow-y-auto overscroll-contain has-[[data-virtual-row]]:[overflow-anchor:none]"
          >
            <div className="ui-reveal mx-auto flex w-full max-w-3xl flex-col gap-5 p-[12px] pb-8 text-sm [overflow-wrap:anywhere] sm:p-6 md:gap-6 lg:p-10">
              <h2
                id="settings-title"
                ref={title}
                tabIndex={-1}
                className="ui-title ui-page-title outline-none"
              >
                {active.title[lang]}
              </h2>
              <SettingsContent fallback={<p role="alert">{t("failed")}</p>} />
            </div>
          </div>
        </main>
      )}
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
