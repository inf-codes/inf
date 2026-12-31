import {
  AgentCode,
  type CodeTheme,
  CodeThemeContext,
} from "@inf.codes/ui/agents/agent-code";
import { Button } from "@inf.codes/ui/components/button";
import { Check, CircleHalf, Moon, Sun } from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { useLayoutEffect, useState } from "react";
import { palette, presets } from "./palette";
import { Preview } from "./preview";

const themeKey = "inf.codes.theme";
const codeKey = "inf.codes.codeScheme";
const modes = {
  system: "System",
  light: "Light",
  dark: "Dark",
  oled: "OLED",
  purple: "Purple",
  red: "Red",
};
const schemes = {
  auto: "Match app theme",
  "github-light-high-contrast": "GitHub Light HC",
  "light-plus": "Light+",
  "gruvbox-light-hard": "Gruvbox Light",
  "github-dark-high-contrast": "GitHub Dark HC",
  "dark-plus": "Dark+",
  dracula: "Dracula",
};
type Theme = keyof typeof modes;
const predefined = ["dark", "light", "oled"] as const;
function read(key: string, options: object, fallback: string) {
  try {
    const value = localStorage.getItem(key);
    if (value && Object.hasOwn(options, value)) return value;
  } catch {}
  return fallback;
}
const current = () => read(themeKey, modes, "system") as Theme;
const code = () => read(codeKey, schemes, "auto");
const customVariables = Object.keys(palette(presets.red).variables);
function paint(theme: Theme, scheme: string) {
  const html = document.documentElement;
  const custom =
    theme === "red" || theme === "purple" ? palette(presets[theme]) : undefined;
  const resolved =
    custom?.mode ??
    (theme === "system"
      ? matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme);
  for (const key of customVariables) html.style.removeProperty(key);
  if (custom)
    for (const [key, value] of Object.entries(custom.variables))
      html.style.setProperty(key, value);
  html.toggleAttribute("data-custom-frame", !!custom);
  html.classList.toggle("dark", resolved !== "light");
  if (theme === "system") html.removeAttribute("data-theme");
  else html.dataset.theme = resolved;
  if (scheme === "auto") html.removeAttribute("data-code-theme");
  else html.dataset.codeTheme = scheme;
}
export function useAppearance() {
  useLayoutEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => paint(current(), code());
    sync();
    media.addEventListener("change", sync);
    window.addEventListener("storage", sync);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
}
export function Appearance() {
  const [selected, select] = useState(current);
  const [scheme, highlight] = useState(code);
  const [error, warn] = useState(false);
  function change(next: Theme, nextCode: string) {
    paint(next, nextCode);
    select(next);
    highlight(nextCode);
    try {
      localStorage.setItem(themeKey, next);
      localStorage.setItem(codeKey, nextCode);
      warn(false);
    } catch {
      warn(true);
    }
  }
  const codeTheme: CodeTheme =
    scheme !== "auto"
      ? (scheme as CodeTheme)
      : document.documentElement.classList.contains("dark")
        ? "dark-plus"
        : "light-plus";
  const themeButton = (mode: Theme) => {
    const preview =
      mode === "system"
        ? matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : mode === "purple" || mode === "red"
          ? palette(presets[mode])
          : mode;
    return (
      <Button
        key={mode}
        variant="ghost"
        aria-pressed={selected === mode}
        onClick={() => change(mode, scheme)}
        className="group/theme ui-card h-auto min-w-0 flex-col items-stretch gap-0 overflow-hidden rounded-xl border-border p-0 hover:border-foreground/35 hover:bg-card aria-pressed:border-foreground aria-pressed:ring-1 aria-pressed:ring-foreground"
      >
        <Preview theme={preview} />
        <span className="flex items-center justify-between gap-1 border-t border-border px-2 py-2 text-xs sm:px-3 sm:py-2.5 sm:text-sm">
          {modes[mode]}
          <span className="grid size-3.5 shrink-0 place-items-center rounded-full border border-foreground/30 group-aria-pressed/theme:bg-primary sm:size-4">
            {selected === mode && (
              <Check className="ui-pop size-2.5 text-primary-foreground sm:size-3" />
            )}
          </span>
        </span>
      </Button>
    );
  };
  return (
    <>
      <p className="ui-hint md:-mt-3">
        Your theme and code colors are saved on this device.
      </p>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="ui-heading mb-3">Theme</legend>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {predefined.map(themeButton)}
        </div>
      </fieldset>
      <section>
        <h3 className="ui-heading mt-0 mb-3">More themes</h3>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {(["system", "purple", "red"] as const).map(themeButton)}
        </div>
      </section>
      <section className="@container min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ui-heading m-0">Syntax highlighting</h3>
          <SelectField
            aria-label="Syntax highlighting"
            className="w-full @min-[23rem]:w-52"
            value={scheme}
            onValueChange={(value) => change(selected, value)}
            items={Object.entries(schemes).map(([value, label]) => ({
              value,
              label,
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
      {error && (
        <p role="alert">This browser could not save appearance settings.</p>
      )}
    </>
  );
}
