import {
  type NamedTheme,
  palette,
  presets,
} from "@inf.codes/plugin-theme-assist/palette";
import {
  type SavedTheme,
  useSetting,
  useThemes,
  writeSetting,
} from "@inf.codes/plugin-theme-assist/themes";
import {
  AgentCode,
  type CodeTheme,
  CodeThemeContext,
} from "@inf.codes/ui/agents/agent-code";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Check,
  CircleHalf,
  Copy,
  Ellipsis,
  Monitor,
  Moon,
  Pencil,
  Plus,
  Sun,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import { useI18n } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Preview } from "./preview";
import { ThemeEditor } from "./theme-editor";
import { useLibraryStatus, useLibrarySync } from "./theme-sync";

const codeKey = "inf.codes.codeScheme";
const modes = { light: "Light", dark: "Dark", oled: "OLED" };
const schemes = {
  auto: "Match app theme",
  "github-light-high-contrast": "GitHub Light HC",
  "light-plus": "Light+",
  "gruvbox-light-hard": "Gruvbox Light",
  "github-dark-high-contrast": "GitHub Dark HC",
  "dark-plus": "Dark+",
  dracula: "Dracula",
};
function useCodeScheme() {
  const scheme = useSetting(codeKey);
  return scheme && Object.hasOwn(schemes, scheme) ? scheme : "auto";
}

const system = () => matchMedia("(prefers-color-scheme: dark)");
function onModeChange(listener: () => void) {
  const media = system();
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
function systemMode() {
  return system().matches ? "dark" : "light";
}

export function useAppearance() {
  useLibrarySync();
  const { active, selected } = useThemes();
  const scheme = useCodeScheme();
  useLayoutEffect(() => {
    const html = document.documentElement;
    const custom = active && palette(active.colors);
    const apply = () => {
      const mode =
        custom?.mode ?? (selected === "system" ? systemMode() : selected);
      html.classList.toggle("dark", mode !== "light");
      if (selected === "system") html.removeAttribute("data-theme");
      else html.dataset.theme = mode;
    };
    apply();
    if (custom) {
      html.toggleAttribute("data-custom-frame", true);
      for (const [key, value] of Object.entries(custom.variables))
        html.style.setProperty(key, value);
    }
    const unsubscribe = onModeChange(apply);
    return () => {
      unsubscribe();
      if (custom) {
        for (const key of Object.keys(custom.variables))
          html.style.removeProperty(key);
        html.removeAttribute("data-custom-frame");
      }
      html.removeAttribute("data-theme");
      html.classList.toggle("dark", systemMode() === "dark");
    };
  }, [active, selected]);
  useLayoutEffect(() => {
    const html = document.documentElement;
    if (scheme !== "auto") html.dataset.codeTheme = scheme;
    return () => html.removeAttribute("data-code-theme");
  }, [scheme]);
}

type Draft = { id?: string; initial: NamedTheme };

export function ThemeShortcut() {
  const { t: tr } = useI18n("ui");
  const { selected, select, themes } = useThemes();
  const [failed, fail] = useState(false);
  const preferred = useSyncExternalStore(onModeChange, systemMode);
  const Icon =
    (selected === "system" ? preferred : selected) === "light" ? Moon : Sun;
  const choices = [
    { id: "system", name: tr("Follow system") },
    ...Object.entries(modes).map(([id, name]) => ({ id, name: tr(name) })),
    ...themes,
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            data-status-theme=""
            size="icon-sm"
            variant="ghost"
            className="size-6"
            aria-label={tr("Theme")}
            title={tr("Theme")}
          />
        }
      >
        <Icon className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        sideOffset={6}
        className="max-h-[min(60vh,var(--available-height))] max-w-64 overflow-y-auto"
      >
        <DropdownMenuRadioGroup
          value={selected}
          onValueChange={(id) => {
            try {
              select(id);
              fail(false);
            } catch {
              fail(true);
            }
          }}
        >
          {choices.map(({ id, name }) => (
            <DropdownMenuRadioItem key={id} value={id} closeOnClick>
              <span className="truncate">{name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
      {failed && <span role="alert">{tr("Could not save your changes.")}</span>}
    </DropdownMenu>
  );
}

export function Appearance() {
  const { t: tr } = useI18n("ui");
  const { shared, online, issue } = useLibraryStatus();
  const { active, selected, select, themes, save, remove } = useThemes();
  const scheme = useCodeScheme();
  const preferred = useSyncExternalStore(onModeChange, systemMode);
  const base = Object.hasOwn(modes, selected)
    ? (selected as keyof typeof modes)
    : preferred;
  const mode = active ? palette(active.colors).mode : base;
  const [editor, edit] = useState<Draft>();
  const [removing, confirm] = useState<SavedTheme>();
  const [error, warn] = useState("");
  function change(action: () => void) {
    try {
      action();
      warn("");
    } catch (e) {
      warn(e instanceof Error ? e.message : tr("Could not save your changes."));
    }
  }
  const codeTheme: CodeTheme =
    scheme !== "auto"
      ? (scheme as CodeTheme)
      : mode === "light"
        ? "light-plus"
        : "dark-plus";
  const themeButton = (item: keyof typeof modes | SavedTheme) => {
    const custom = typeof item !== "string";
    const id = custom ? item.id : item;
    const name = custom ? item.name : tr(modes[item]);
    return (
      <div key={id} className="relative min-w-0">
        <Button
          variant="ghost"
          aria-pressed={selected === id}
          onClick={() => change(() => select(id))}
          className="group/theme ui-card h-auto w-full min-w-0 flex-col items-stretch gap-0 overflow-hidden rounded-xl border-border p-0 hover:border-foreground/35 hover:bg-card aria-pressed:border-foreground aria-pressed:ring-1 aria-pressed:ring-foreground"
        >
          <Preview theme={custom ? palette(item.colors) : item} />
          <span
            className={`flex min-w-0 items-center gap-1.5 border-t border-border px-2 text-xs sm:px-3 sm:text-sm ${custom ? "h-11 pr-10 sm:pr-10" : "justify-between py-2 sm:py-2.5"}`}
          >
            <span className="truncate" dir="auto">
              {name}
            </span>
            <span className="grid size-3.5 shrink-0 place-items-center rounded-full border border-foreground/30 group-aria-pressed/theme:bg-primary sm:size-4">
              {selected === id && (
                <Check className="ui-pop size-2.5 text-primary-foreground sm:size-3" />
              )}
            </span>
          </span>
        </Button>
        {custom && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Manage ${name}`}
              render={
                <Button
                  size="icon"
                  variant="ghost"
                  className="absolute right-1.5 bottom-1.5 text-muted-foreground pointer-coarse:right-0.5 pointer-coarse:bottom-0.5 pointer-coarse:size-10"
                />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem
                onClick={() =>
                  edit({ id, initial: { name, colors: item.colors } })
                }
              >
                <Pencil />
                {tr("Edit")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  edit({ initial: { name: "", colors: item.colors } })
                }
              >
                <Copy />
                {tr("Duplicate")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => confirm(item)}>
                <Trash2 />
                {tr("Remove")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );
  };
  return (
    <>
      <p className="ui-hint md:-mt-3">
        {tr("Follow system uses each device’s light or dark mode.")}
      </p>
      <section>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="ui-heading m-0">{tr("Theme")}</h3>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={selected === "system"}
            onClick={() => change(() => select("system"))}
            className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground pointer-coarse:h-10"
          >
            <Monitor /> {tr("Follow system")}{" "}
            {selected === "system" && <Check />}
          </Button>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {(["dark", "light", "oled"] as const).map(themeButton)}
        </div>
      </section>
      <section className="@container min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ui-heading m-0">{tr("My themes")}</h3>
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:h-10"
            onClick={() =>
              edit({
                initial: { name: "", colors: active?.colors ?? presets[base] },
              })
            }
          >
            <Plus />
            {tr("New theme")}
          </Button>
        </div>
        {themes.length > 0 && (
          <div className="grid grid-cols-2 gap-2 @min-[32rem]:grid-cols-3 @min-[32rem]:gap-3">
            {themes.map(themeButton)}
          </div>
        )}
        <p className="ui-hint" aria-live="polite">
          {issue ||
            (online
              ? tr("Themes sync across devices connected to this computer.")
              : shared
                ? tr("Offline. Changes will sync when you reconnect.")
                : tr("Themes are saved on this device."))}
        </p>
        {!themes.length && (
          <p className="ui-hint">
            {tr("Ask an agent to design a theme and install it from chat.")}
          </p>
        )}
      </section>
      {error && <p role="alert">{error}</p>}
      <Sheet
        open={!!editor}
        onOpenChange={(open) => {
          if (!open) edit(undefined);
        }}
      >
        <SheetContent className="min-w-0 gap-0 border-border bg-background data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]">
          <SheetHeader className="shrink-0 border-b border-border">
            <SheetTitle>
              {editor?.id ? tr("Edit theme") : tr("New theme")}
            </SheetTitle>
          </SheetHeader>
          {editor && (
            <ThemeEditor
              initial={editor.initial}
              onCancel={() => edit(undefined)}
              onSave={(theme) => {
                const id = save(theme, editor.id);
                if (!editor.id) select(id);
                warn("");
                edit(undefined);
              }}
            />
          )}
        </SheetContent>
      </Sheet>
      <Dialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) confirm(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("Remove theme?")}</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {shared
                ? tr(
                    "Remove “{name}” from the shared library on all devices?",
                    { name: removing?.name ?? "" },
                  )
                : tr("Remove “{name}” from this device?", {
                    name: removing?.name ?? "",
                  })}
              {removing?.id === selected &&
                " " + tr("Your theme will follow the system.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => confirm(undefined)}>
              {tr("Cancel")}
            </Button>
            <Button
              onClick={() => {
                if (removing) change(() => remove(removing.id));
                confirm(undefined);
              }}
            >
              {tr("Remove theme")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <section className="@container min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ui-heading m-0">{tr("Syntax highlighting")}</h3>
          <SelectField
            aria-label={tr("Syntax highlighting")}
            className="w-full @min-[23rem]:w-52"
            value={scheme}
            onValueChange={(value) =>
              change(() => writeSetting(codeKey, value))
            }
            items={Object.entries(schemes).map(([value, label]) => ({
              value,
              label: value === "auto" ? tr(label) : label,
              icon:
                value === "auto" ? (
                  <CircleHalf />
                ) : value.includes("light") ? (
                  <Sun />
                ) : (
                  <Moon />
                ),
            }))}
          />
        </div>
        <CodeThemeContext value={codeTheme}>
          <div className="overflow-auto rounded-xl border border-border bg-muted px-4 py-3 sm:text-[13px]">
            <AgentCode
              code={
                'function greet(name: string) {\n  return "Hello, " + name;\n}'
              }
              language="typescript"
            />
          </div>
        </CodeThemeContext>
      </section>
    </>
  );
}
