import {
  baseRoles,
  type Colors,
  hex,
  type NamedTheme,
  optionalRoles,
  palette,
  presets,
  type Role,
  sameColors,
  validName,
  validTheme,
} from "@inf.codes/plugin-theme-assist/palette";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { useId, useMemo, useState } from "react";
import { Preview } from "./preview";

const bases = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["oled", "OLED"],
] as const;

function ColorField({
  role,
  value,
  effective,
  onChange,
  onToggle,
}: {
  role: Role;
  value?: string;
  effective: string;
  onChange: (value: string) => void;
  onToggle?: () => void;
}) {
  const id = useId();
  const label = role.charAt(0).toUpperCase() + role.slice(1);
  const color = value ?? effective;
  const valid = hex.test(color);
  const hint = !valid
    ? "Use #RRGGBB"
    : color.toLowerCase() !== effective.toLowerCase()
      ? `Uses ${effective}`
      : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5 py-2">
      <div className="min-w-fit flex-1">
        <Label htmlFor={id} className="font-normal leading-5">
          {label}
        </Label>
        {hint && (
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      {onToggle && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={`${label} custom color`}
          aria-pressed={value !== undefined}
          onClick={onToggle}
          className="h-8 px-1.5 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground pointer-coarse:h-10"
        >
          {value === undefined ? "Auto" : "Custom"}
        </Button>
      )}
      <div className="relative w-[7.25rem] shrink-0">
        <Input
          id={id}
          aria-label={`${label} hex`}
          aria-invalid={!valid}
          aria-describedby={hint ? `${id}-hint` : undefined}
          value={color}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="pr-1 pl-9 font-mono pointer-coarse:h-10"
        />
        <input
          type="color"
          aria-label={`${label} color`}
          value={valid ? color : effective}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="absolute inset-y-0 left-0 my-auto size-8 cursor-pointer appearance-none rounded-lg border-0 bg-transparent p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10 pointer-coarse:py-2.5 [&::-moz-color-swatch]:rounded-md [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border [&::-webkit-color-swatch]:border-foreground/20"
        />
      </div>
    </div>
  );
}

export function ThemeEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: NamedTheme;
  onSave: (theme: NamedTheme) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [editedName, setName] = useState<string>();
  const name = editedName ?? initial.name;
  const [colors, setColors] = useState(initial.colors);
  const [error, setError] = useState("");
  // Keep the last valid swatch and preview while a hex code is incomplete.
  const [partial, setPartial] = useState<Partial<Colors>>({});
  const preview = useMemo(() => palette(colors), [colors]);
  const theme = { name: name.trim(), colors: { ...colors, ...partial } };
  const invalidName = editedName !== undefined && !validName(theme.name);
  const valid = validTheme(theme);

  function change(role: Role, value: string) {
    setError("");
    if (!hex.test(value)) {
      setPartial({ ...partial, [role]: value });
      return;
    }
    const { [role]: _, ...rest } = partial;
    setPartial(rest);
    setColors({ ...colors, [role]: value });
  }

  function toggle(role: (typeof optionalRoles)[number]) {
    if (theme.colors[role] === undefined) {
      change(role, preview.effective[role]);
      return;
    }
    const { [role]: _, ...next } = colors;
    const { [role]: _draft, ...rest } = partial;
    setError("");
    setColors(next);
    setPartial(rest);
  }

  function field(role: Role) {
    const optional = optionalRoles.find((key) => key === role);
    return (
      <ColorField
        key={role}
        role={role}
        value={theme.colors[role]}
        effective={preview.effective[role]}
        onChange={(value) => change(role, value)}
        onToggle={optional && (() => toggle(optional))}
      />
    );
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        try {
          onSave(theme);
        } catch (issue) {
          setError(
            issue instanceof Error && issue.message
              ? issue.message
              : "Could not save this theme.",
          );
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-4 border-b border-border p-4">
        <div className="min-w-0 flex-1 space-y-2">
          <Label htmlFor={id}>Theme name</Label>
          <Input
            id={id}
            aria-label="Theme name"
            aria-invalid={invalidName}
            aria-describedby={invalidName ? `${id}-hint` : undefined}
            autoComplete="off"
            placeholder="My theme"
            value={name}
            onChange={(event) => {
              setError("");
              setName(event.currentTarget.value);
            }}
            className="h-9 pointer-coarse:h-10"
          />
          {invalidName && (
            <p id={`${id}-hint`} role="alert" className="text-xs">
              Use 1–48 letters, numbers, spaces or . _ ( ) -
            </p>
          )}
        </div>
        <div
          className="w-[30%] shrink-0 overflow-hidden rounded-xl border border-border p-1"
          style={{ backgroundColor: preview.effective.frame }}
        >
          <div className="overflow-hidden rounded-lg">
            <Preview theme={preview} />
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4">
        <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">Base palette</legend>
          <div className="grid grid-cols-3 gap-2">
            {bases.map(([key, label]) => (
              <Button
                type="button"
                key={key}
                variant="outline"
                aria-pressed={sameColors(theme.colors, presets[key])}
                className="h-9 min-w-0 px-1 aria-pressed:border-foreground aria-pressed:bg-muted pointer-coarse:h-10"
                onClick={() => {
                  setError("");
                  setPartial({});
                  setColors(presets[key]);
                }}
              >
                <span
                  aria-hidden="true"
                  className="grid size-4 shrink-0 place-items-center rounded-full border border-foreground/25"
                  style={{ backgroundColor: presets[key].background }}
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: presets[key].primary }}
                  />
                </span>
                {label}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">Surfaces</legend>
          <div className="ui-group px-3">
            {baseRoles.slice(0, 6).map(field)}
          </div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">Text and accents</legend>
          <div className="ui-group px-3">{baseRoles.slice(6).map(field)}</div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">Details</legend>
          <div className="ui-group px-3">{optionalRoles.map(field)}</div>
          <p className="ui-hint mt-2 text-xs">
            Auto links Control and Separator to Border, and Focus to Primary.
          </p>
        </fieldset>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border p-4">
        {error && (
          <p role="alert" className="w-full text-sm wrap-anywhere">
            {error}
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          className="pointer-coarse:h-10"
        >
          Cancel
        </Button>
        <Button type="submit" disabled={!valid} className="pointer-coarse:h-10">
          Save theme
        </Button>
      </div>
    </form>
  );
}
