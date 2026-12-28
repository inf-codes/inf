import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, PluginContext } from "@inf.codes/plugin-sdk";
import { ActionList } from "@inf.codes/ui/components/action-list";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  Check,
  ChevronRight,
  Copy,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  changeTheme,
  compare,
  type Library,
  namedThemes,
  readLibrary,
  type Saved,
  sameTheme,
  themeError,
} from "./library";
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
  validColors,
  validName,
} from "./palette";
import { Preview } from "./preview";
import { previewTheme, selectCustom, themes, useSelection } from "./theme";

type Edit = { initial: NamedTheme; base?: Saved; remove?: boolean };

function ColorField({
  role,
  value,
  effective,
  change,
}: {
  role: Role;
  value: string | undefined;
  effective: string;
  change: (value: string) => void;
}) {
  const { t } = useTranslation("settings");
  const id = useId();
  const valid = value === undefined || hex.test(value);
  const adjusted =
    value !== undefined &&
    valid &&
    value.toLowerCase() !== effective.toLowerCase();
  const label = t(`colors.${role}`);
  return (
    <div className="flex items-center gap-2">
      <Label
        htmlFor={id}
        className="min-w-0 flex-1 flex-col items-start gap-0.5 text-sm font-normal"
      >
        {label}
        {(!valid || adjusted) && (
          <span id={`${id}-hint`} className="text-xs text-muted-foreground">
            {valid ? t("adjusted", { color: effective }) : "#RRGGBB"}
          </span>
        )}
      </Label>
      <Input
        id={id}
        className="h-10 w-24 px-2 font-mono sm:h-9 sm:w-23"
        value={value ?? ""}
        placeholder={value === undefined ? effective : undefined}
        aria-label={label}
        aria-describedby={!valid || adjusted ? `${id}-hint` : undefined}
        spellCheck={false}
        autoCorrect="off"
        autoComplete="off"
        autoCapitalize="off"
        aria-invalid={!valid}
        onChange={(event) => change(event.currentTarget.value)}
      />
      <input
        type="color"
        aria-label={t("pickColor", { role: label })}
        className="size-10 shrink-0 cursor-pointer appearance-none rounded-lg border border-input p-0.5 sm:size-9 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
        value={valid && value ? value : effective}
        onChange={(event) => change(event.currentTarget.value)}
      />
    </div>
  );
}

function Editor({
  library,
  dispatch,
  edit,
  close,
}: {
  library: Library;
  dispatch: Dispatch;
  edit: Edit;
  close: () => void;
}) {
  const { t } = useTranslation("settings");
  const id = useId();
  const { base, initial, remove } = edit;
  const [name, setName] = useState(initial.name);
  const [colors, setColors] = useState(initial.colors);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const valid = validColors(colors);
  const validTitle = validName(name.trim());
  const duplicate = namedThemes(library).some(
    (item) =>
      item.id !== base?.id &&
      item.theme.name.toLowerCase() === name.trim().toLowerCase(),
  );
  const current = base && library.entries.get(base.id);
  const stale = base && (!current || compare(base, current) !== 0);
  const offline = base ? !library.targets.has(base.id) : !library.target;
  const problem = stale
    ? "conflict"
    : offline
      ? "offline"
      : (error ??
        (!remove &&
          (!valid
            ? "invalidColor"
            : name && !validTitle
              ? "invalidName"
              : duplicate
                ? "duplicateName"
                : undefined)));

  const preview = useMemo(() => {
    const safe: Colors = { ...colors };
    for (const role of baseRoles)
      if (!hex.test(colors[role])) safe[role] = initial.colors[role];
    for (const role of optionalRoles) {
      const value = colors[role];
      if (value !== undefined && !hex.test(value)) delete safe[role];
    }
    return palette(safe);
  }, [colors, initial]);
  useLayoutEffect(() => {
    if (!remove) previewTheme(preview);
  }, [preview, remove]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      previewTheme();
    };
  }, []);

  const locked = busy || error === "uncertain";
  async function save() {
    if (
      locked ||
      stale ||
      offline ||
      (!remove && (!valid || !validTitle || duplicate))
    )
      return;
    setBusy(true);
    try {
      const result = await changeTheme(
        dispatch,
        library,
        remove ? null : { name: name.trim(), colors },
        base,
      );
      if (!mounted.current) return;
      if (!remove) selectCustom(library.scope, result.id, result.entry);
      close();
    } catch (reason) {
      setError(themeError(reason));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={
          remove ? "" : "flex flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        }
      >
        {remove ? (
          <>
            <DialogTitle className="[overflow-wrap:anywhere]">
              {t("deleteTitle", { name })}
            </DialogTitle>
            <DialogDescription>{t("deleteHint")}</DialogDescription>
          </>
        ) : (
          <>
            <div className="flex items-center gap-4 border-b px-4 py-3 sm:px-6 sm:py-4">
              <div className="flex-1">
                <DialogTitle>
                  {t(base ? "editTitle" : "createTitle")}
                </DialogTitle>
                <DialogDescription className="mt-1 text-xs">
                  {t("previewHint")}
                </DialogDescription>
              </div>
              <span className="w-20 overflow-hidden rounded-lg border sm:w-28">
                <Preview theme={preview} />
              </span>
            </div>
            <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6">
              <div className="space-y-2">
                <Label htmlFor={id}>{t("themeName")}</Label>
                <Input
                  id={id}
                  className="h-10"
                  value={name}
                  placeholder={t("nameHint")}
                  aria-invalid={(!!name && !validTitle) || duplicate}
                  onChange={(event) => {
                    setName(event.currentTarget.value);
                    if (!locked) setError(undefined);
                  }}
                />
              </div>
              <fieldset>
                <legend className="mb-2 font-medium">{t("startFrom")}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {([...themes, "purple", "red"] as const).map((key) => (
                    <Button
                      key={key}
                      variant="outline"
                      className="h-10 gap-1.5 px-2 sm:h-9"
                      aria-pressed={sameColors(colors, presets[key])}
                      onClick={() => setColors(presets[key])}
                    >
                      <span
                        aria-hidden="true"
                        className="grid size-4 grid-cols-2 overflow-hidden rounded-full border border-foreground/30"
                      >
                        <span
                          style={{ backgroundColor: presets[key].background }}
                        />
                        <span
                          style={{ backgroundColor: presets[key].primary }}
                        />
                      </span>
                      {t(key)}
                      {sameColors(colors, presets[key]) && (
                        <Check className="size-3" aria-hidden="true" />
                      )}
                    </Button>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-5 sm:grid-cols-2 sm:gap-7">
                {[baseRoles.slice(0, 6), baseRoles.slice(6)].map(
                  (group, index) => (
                    <fieldset key={group[0]} className="min-w-0 space-y-2">
                      <legend className="mb-2 font-medium">
                        {t(index ? "details" : "surfaces")}
                      </legend>
                      {group.map((role) => (
                        <ColorField
                          key={role}
                          role={role}
                          value={colors[role]}
                          effective={preview.effective[role]}
                          change={(value) =>
                            setColors((old) => ({ ...old, [role]: value }))
                          }
                        />
                      ))}
                    </fieldset>
                  ),
                )}
              </div>
              <details
                className="group scroll-mb-4 border-t pt-1"
                onToggle={({ currentTarget }) => {
                  if (currentTarget.open)
                    currentTarget.scrollIntoView({ block: "nearest" });
                }}
              >
                <summary className="flex min-h-10 cursor-pointer items-center gap-1.5 rounded-md font-medium [&::-webkit-details-marker]:hidden">
                  <ChevronRight
                    className="size-4 group-open:rotate-90"
                    aria-hidden="true"
                  />
                  {t("advanced")}
                </summary>
                <p className="ui-hint mb-3">{t("advancedHint")}</p>
                <div className="grid gap-2 sm:grid-cols-2 sm:gap-x-7">
                  {optionalRoles.map((role) => (
                    <ColorField
                      key={role}
                      role={role}
                      value={colors[role]}
                      effective={preview.effective[role]}
                      change={(value) =>
                        setColors((old) => {
                          const next = { ...old };
                          if (value) next[role] = value;
                          else delete next[role];
                          return next;
                        })
                      }
                    />
                  ))}
                </div>
              </details>
            </div>
          </>
        )}
        <div className={remove ? "" : "border-t px-3 py-3 sm:px-6 sm:py-4"}>
          {problem && (
            <p role="alert" className="mb-2 text-sm">
              {t(problem)}
            </p>
          )}
          <div className="flex items-center justify-end gap-1 sm:gap-2">
            {!remove && (
              <Button
                variant="ghost"
                className="mr-auto h-10 px-2"
                aria-label={t("revert")}
                title={t("revert")}
                disabled={locked}
                onClick={() => {
                  setColors(initial.colors);
                  setName(initial.name);
                  setError(undefined);
                }}
              >
                <RotateCcw aria-hidden="true" />
                <span className="max-sm:sr-only">{t("revert")}</span>
              </Button>
            )}
            <Button
              className="h-10 px-2"
              variant="ghost"
              disabled={busy}
              onClick={close}
            >
              {t("cancel")}
            </Button>
            <Button
              className="h-10"
              disabled={
                locked ||
                offline ||
                stale ||
                (!remove && (!valid || !validTitle || duplicate))
              }
              onClick={save}
            >
              {t(busy ? "saving" : remove ? "delete" : "saveApply")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ThemeLibrary({ state, dispatch }: PluginContext) {
  const library = useMemo(() => readLibrary(state), [state]);
  // Drop drafts from the old group before showing a new group's library.
  return (
    <LibrarySection key={library.scope} library={library} dispatch={dispatch} />
  );
}

const ThemeRow = memo(
  function ThemeRow({
    item,
    selected,
    scope,
    edit,
  }: {
    item: Saved;
    selected: boolean;
    scope: string;
    edit: (value: Edit) => void;
  }) {
    const { t } = useTranslation("settings");
    const { id, theme } = item;
    return (
      <>
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-1.5 text-sm sm:gap-3 sm:px-2"
          aria-pressed={selected}
          onClick={() => selectCustom(scope, id, item)}
        >
          <span className="w-12 shrink-0 overflow-hidden rounded-md border sm:w-20">
            <Preview theme={palette(theme.colors)} />
          </span>
          <span className="whitespace-normal text-left [overflow-wrap:anywhere]">
            {theme.name}
          </span>
          {selected && <Check aria-hidden="true" className="text-primary" />}
        </Button>
        {(
          [
            ["edit", Pencil, { base: item, initial: theme }],
            [
              "duplicate",
              Copy,
              {
                initial: {
                  name: t("copyName", { name: theme.name }),
                  colors: theme.colors,
                },
              },
            ],
            ["remove", Trash2, { base: item, initial: theme, remove: true }],
          ] as const
        ).map(([action, Icon, next]) => (
          <Button
            key={action}
            aria-label={t(action, { name: theme.name })}
            title={t(action, { name: theme.name })}
            variant="ghost"
            size="icon"
            className="size-10 text-muted-foreground"
            onClick={() => edit(next)}
          >
            <Icon aria-hidden="true" />
          </Button>
        ))}
      </>
    );
  },
  (a, b) =>
    a.scope === b.scope &&
    a.selected === b.selected &&
    a.edit === b.edit &&
    a.item.id === b.item.id &&
    compare(a.item, b.item) === 0 &&
    sameTheme(a.item.theme, b.item.theme),
);

function LibrarySection({
  library,
  dispatch,
}: {
  library: Library;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("settings");
  const entries = useMemo(() => namedThemes(library), [library]);
  const selected = useSelection();
  const [edit, setEdit] = useState<Edit>();
  const active = entries.find((item) => item.id === selected);
  const start = themes.find((value) => value === selected) ?? "dark";

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="ui-heading">{t("custom")}</h3>
        <Button
          className="h-10 sm:h-9"
          variant="outline"
          onClick={() =>
            setEdit({
              initial: {
                name: "",
                colors: active?.theme.colors ?? presets[start],
              },
            })
          }
        >
          <Plus aria-hidden="true" />
          {t("create")}
        </Button>
      </div>
      <p className="ui-hint">{t(library.target ? "sharing" : "offline")}</p>
      {entries.length > 0 && (
        <ActionList
          items={entries}
          estimate={66}
          pin={edit?.base?.id}
          className="ui-group px-2"
          rowClassName="flex min-w-0 items-center gap-0.5 py-2"
        >
          {(item) => (
            <ThemeRow
              item={item}
              scope={library.scope}
              selected={selected === item.id}
              edit={setEdit}
            />
          )}
        </ActionList>
      )}
      {edit && (
        <Editor
          library={library}
          dispatch={dispatch}
          edit={edit}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  );
}
