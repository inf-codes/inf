import { registerComputerUse } from "@inf.codes/plugin-computer-use/settings";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  Blocks,
  Settings as Gear,
  Palette,
  SlidersHorizontal,
} from "@inf.codes/ui/components/icons";
import {
  Select,
  SelectContent,
  SelectField,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@inf.codes/ui/components/select";
import { Selection } from "@inf.codes/ui/components/selection";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import {
  type Area,
  defineView,
  Icon,
  type LocalViews,
  PageOutlet,
  type PageProps,
  useArea,
  useCore,
  useI18n,
  useLanguage,
  useViews,
  type Selection as WorkspaceSelection,
} from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Appearance, ThemeShortcut, useAppearance } from "./appearance";
import {
  UpdateIndicator,
  UpdateSettings,
  useUpdates,
  useUpdateWatcher,
} from "./updates";

const pages = "workbench.pages/v1";
const settings = "settings.pages/v1";
const confirmDelete = "inf.codes.chat-list.confirm-delete";

type SettingsItem = Area["items"][number];

function settingsSections(items: SettingsItem[], views?: LocalViews) {
  // Settings and provider setup belong with the required views even when
  // the user can disable their plugins.
  const primaryOwners = new Set(["inf.settings", "inf.providers"]);
  for (const view of views?.list() ?? []) {
    if (view.required) primaryOwners.add(view.id);
  }
  const primary: SettingsItem[] = [];
  const extensions: SettingsItem[] = [];
  for (const item of items) {
    const [owner] = item.page.split("/", 1);
    if (primaryOwners.has(owner)) primary.push(item);
    else extensions.push(item);
  }
  return { primary, extensions };
}

function PageIcon({ item }: { item: SettingsItem }) {
  if (item.icon) return <Icon glyph={item.icon} size={16} />;
  if (item.page.endsWith("/appearance")) return <Palette />;
  if (item.page.endsWith("/general")) return <SlidersHorizontal />;
  return <Blocks />;
}

function option(item: SettingsItem) {
  return (
    <SelectItem key={item.id} value={item.page} label={item.label}>
      <PageIcon item={item} />
      <span className="min-w-0">{item.label}</span>
    </SelectItem>
  );
}

function languageName(tag: string) {
  try {
    const name = new Intl.DisplayNames([tag], { type: "language" }).of(tag);
    if (name && name !== tag)
      return name[0].toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    // Older WebViews may not ship names for every installed language.
  }
  return tag;
}

function Language() {
  const { t } = useI18n();
  const { languages, language, setLanguage } = useLanguage();
  const items = useMemo(
    () => [
      { value: "system", label: t("system") },
      ...languages.map((tag) => ({
        value: tag,
        label: languageName(tag),
        lang: tag,
      })),
    ],
    [languages, t],
  );
  return (
    <section>
      <h3 className="ui-heading mb-3">{t("language")}</h3>
      <div className="ui-group">
        <div className="ui-row">
          <div className="min-w-0 flex-1 basis-52">
            <label className="text-sm font-medium" htmlFor="interface-language">
              {t("displayLanguage")}
            </label>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {t("sync")}
            </p>
          </div>
          <SelectField
            id="interface-language"
            aria-label={t("displayLanguage")}
            className="w-full min-w-0 sm:w-48"
            value={language}
            items={items}
            onValueChange={setLanguage}
            virtualized
          />
        </div>
      </div>
    </section>
  );
}

function General() {
  const { t } = useI18n();
  const { state, selected } = useCore();
  const [confirm, ask] = useState(() => {
    try {
      return localStorage.getItem(confirmDelete) !== "false";
    } catch {
      return true;
    }
  });
  const [error, warn] = useState(false);
  useLayoutEffect(
    () =>
      onPreference(confirmDelete, (value) => {
        ask(value !== "false");
        warn(false);
      }),
    [],
  );
  return (
    <>
      <Language />
      <UpdateSettings />
      <section>
        <h3 className="ui-heading mb-3">{t("chats")}</h3>
        <div className="ui-group">
          <label
            className="ui-row cursor-pointer"
            htmlFor="delete-confirmation"
          >
            <span className="text-sm font-medium">{t("confirmDelete")}</span>
            <Switch
              id="delete-confirmation"
              checked={confirm}
              onCheckedChange={(value) =>
                warn(!savePreference(confirmDelete, String(value)))
              }
            />
          </label>
        </div>
        {error && <p role="alert">{t("notSaved")}</p>}
      </section>
      {state && (
        <section>
          <h3 className="ui-heading mb-3">{selected ?? t("local")}</h3>
          <dl className="ui-group m-0">
            {Object.entries({
              deviceId: state.identity.deviceId,
              nodeId: state.identity.nodeId,
              networkId: state.identity.networkId,
            }).map(([label, id]) => (
              <div key={label} className="ui-row">
                <dt className="font-medium">{t(label)}</dt>
                <dd className="m-0 select-all font-mono text-xs text-muted-foreground wrap-anywhere">
                  {id}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

function SettingsButton({ page, general }: { page: string; general: string }) {
  const { t } = useI18n();
  useAppearance();
  useUpdateWatcher();
  const { notice, pending, update, act } = useUpdates();
  const screens = useArea(pages);
  const area = useArea(settings);
  const views = useViews();
  // Sections with their own rail shortcut highlight that button instead.
  const shortcut = area.items.some(
    (item) => item.page === area.activeId && item.group === "Shortcuts",
  );
  const active = screens.activeId === page && !shortcut;
  const updates = () => {
    area.open(general);
    screens.open(page);
  };
  const open = () => {
    if (notice && window.matchMedia("(width < 380px)").matches)
      return updates();
    if (shortcut || !area.activeId) {
      const { primary } = settingsSections(area.items, views);
      const first = primary.find((item) => item.group !== "Shortcuts");
      if (first) area.open(first.page);
    }
    screens.open(page);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.code === "Comma" &&
        !e.isComposing &&
        !e.altKey &&
        !e.shiftKey &&
        !e.defaultPrevented &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <>
      {notice && (
        <UpdateIndicator
          notice={notice}
          pending={pending}
          onClick={update?.platform === "desktop" ? act : updates}
        />
      )}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={t("settings")}
              aria-pressed={active}
              variant="ghost"
              size="icon"
              className={`relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:text-primary-foreground md:size-9 md:rounded-lg ${notice ? "" : "md:mt-auto"}`}
              onClick={open}
            />
          }
        >
          {active && (
            <span className="ui-pop pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-primary" />
          )}
          <Gear
            className="size-5 md:size-[18px] motion-safe:transition-transform in-aria-pressed:scale-110"
            aria-hidden="true"
          />
          {notice && (
            <span
              role="status"
              className="absolute end-1.5 top-1.5 size-2 rounded-full bg-brand min-[380px]:sr-only"
            >
              <span className="sr-only">{notice}</span>
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={7}>
          {t("settings")}
        </TooltipContent>
      </Tooltip>
    </>
  );
}

function Settings({ active }: PageProps) {
  const { t } = useI18n();
  const area = useArea(settings);
  const screens = useArea(pages);
  const { primary, extensions } = settingsSections(area.items, useViews());
  const current =
    area.items.find((item) => item.page === area.activeId) ??
    primary[0] ??
    extensions[0];
  useEffect(() => {
    if (!area.activeId && current) area.open(current.page);
  }, [area, current]);
  useEffect(() => {
    if (!active) return;
    const close = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.isComposing &&
        !e.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"], [role="listbox"],[role="menu"]',
        )
      ) {
        e.preventDefault();
        screens.back();
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [active, screens]);
  const button = (item: SettingsItem) => (
    <Button
      key={item.id}
      className="relative isolate h-10 w-full justify-start gap-3 px-3 text-sm font-normal text-muted-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
      aria-current={current?.page === item.page ? "page" : undefined}
      onClick={() => area.open(item.page)}
      variant="ghost"
    >
      {current?.page === item.page && <Selection group="settings-page" />}
      <PageIcon item={item} />
      <span className="truncate">{item.label}</span>
    </Button>
  );
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation" data-sidebar="true">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 gap-1 px-2 text-(length:--text-ui) text-muted-foreground md:h-7"
            aria-label={t("close")}
            onClick={screens.back}
          >
            <ArrowLeft /> {t("back")}
          </Button>
        </div>
        <h1
          className="truncate px-1 text-(length:--text-ui) font-medium md:px-3"
          data-tauri-drag-region=""
        >
          {t("settings")}
        </h1>
      </header>
      <main
        aria-label={t("settings")}
        data-settings=""
        className="workspace-panels"
      >
        <nav
          aria-label={t("pages")}
          className="workspace-sidebar gap-1 overflow-y-auto p-3 max-md:hidden"
        >
          {primary.map(button)}
          {extensions.length > 0 && (
            <>
              <h2 className="mt-4 px-3 py-1 text-xs font-medium text-muted-foreground">
                {t("extensions")}
              </h2>
              {extensions.map(button)}
            </>
          )}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
          {current && (
            <div className="border-b border-border p-3 md:hidden">
              <Select
                value={current.page}
                onValueChange={(value) => {
                  if (value) area.open(value);
                }}
              >
                <SelectTrigger
                  aria-label={t("section")}
                  className="h-10 w-full"
                >
                  <SelectValue>
                    <PageIcon item={current} />
                    <span data-slot="select-label" className="truncate">
                      {current.label}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {primary.map(option)}
                  {extensions.length > 0 && (
                    <SelectGroup>
                      <SelectLabel className="pt-3 font-medium">
                        {t("extensions")}
                      </SelectLabel>
                      {extensions.map(option)}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
            </div>
          )}
          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            data-list-viewport=""
          >
            <div
              data-settings-content=""
              className="mx-auto flex w-full flex-col text-sm [overflow-wrap:anywhere]"
            >
              <h2 className="ui-title max-md:sr-only">{current?.label}</h2>
              <PageOutlet area={area} visible={active} />
            </div>
          </div>
        </div>
      </main>
    </>
  );
}

export default defineView((ui) => {
  ui.navigation.defineArea(settings);
  const page = ui.pages.register({
    area: settings,
    id: "general",
    render: General,
  });
  ui.navigation.add(settings, {
    id: "general",
    page,
    label: "General",
    order: 2,
  });
  const appearance = ui.pages.register({
    id: "appearance",
    area: settings,
    render: Appearance,
  });
  ui.navigation.add(settings, {
    id: "appearance",
    page: appearance,
    label: "Appearance",
    order: 3,
  });
  registerComputerUse(ui, settings);
  const screen = ui.pages.register({
    area: pages,
    id: "settings",
    render: Settings,
  });
  ui.slots.add<WorkspaceSelection>("workbench.tools/v1", ({ statusBar }) => (
    <>
      <SettingsButton page={screen} general={page} />
      {statusBar?.end(<ThemeShortcut />)}
    </>
  ));
});
