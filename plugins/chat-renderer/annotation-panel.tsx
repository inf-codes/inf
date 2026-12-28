import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import {
  CornerDownLeft,
  Pencil,
  Trash2,
  Undo,
  X,
} from "@inf.codes/ui/components/icons";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { useLayoutEffect, useRef } from "react";
import type { Annotations } from "./use-annotations";

// Match the raster marks in the default theme and use the theme's own
// primary button colors when the user has chosen a custom palette.
export const annotationAction =
  "in-[:root:not([data-custom-frame])]:bg-(--mark) in-[:root:not([data-custom-frame])]:text-white in-[:root:not([data-custom-frame])]:hover:bg-(--mark)/90";

const iconSize = "size-9 md:size-7 pointer-coarse:size-10";
const badge =
  "mt-px grid size-5 shrink-0 place-items-center rounded-full bg-(--mark) text-xs font-medium text-white tabular-nums";

export function AnnotationPanel({
  state,
  finish,
}: {
  state: Annotations;
  finish: () => void;
}) {
  const { t } = useTranslation("provider-activity");
  const { editor, notes, input, selected, saving } = state;
  const active = useRef<HTMLLIElement>(null);
  const editing = editor?.index;
  useLayoutEffect(() => {
    if (editing !== undefined) input.current?.focus({ preventScroll: true });
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [editing, input, selected]);

  return (
    <aside
      aria-label={t("annotations.notes")}
      className={`flex max-h-[43cqh] w-full shrink-0 flex-col overflow-hidden rounded-2xl bg-popover text-popover-foreground shadow-floating ring-1 ring-foreground/10 md:max-h-[100cqh] md:w-(--notes-width) ${editor ? "max-md:[@media(max-height:580px)]:max-h-[min(100cqh,11rem)] max-md:[@media(max-height:580px)]:[&_:is(header,footer,li:not(:has(textarea)))]:hidden" : ""}`}
    >
      <header className="flex shrink-0 items-center gap-1 border-b px-2 py-1 md:py-2">
        <h2 className="mr-auto pl-2 font-semibold tabular-nums">
          {t("annotations.notes")}{" "}
          <span className="ml-1 font-normal text-muted-foreground tabular-nums">
            {notes.length}
          </span>
        </h2>
        {state.canUndo && !editor && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={iconSize}
            disabled={saving}
            title={t("annotations.undo")}
            aria-label={t("annotations.undo")}
            onClick={state.revert}
          >
            <Undo />
          </Button>
        )}
        {!!notes.length && !editor && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 px-1.5 text-xs text-muted-foreground"
            disabled={saving}
            onClick={() => state.change([])}
          >
            {t("annotations.clear")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={iconSize}
          disabled={saving || !!editor}
          aria-label={t("closeImage")}
          title={t("closeImage")}
          onClick={finish}
        >
          <X />
        </Button>
      </header>
      <ol className="min-h-0 overflow-y-auto overscroll-contain p-2 empty:hidden">
        {state.visible.map((note, i) =>
          editor?.index === i ? (
            <li
              key={i}
              ref={active}
              className="rounded-xl p-2 ring-2 ring-(--mark) in-data-[custom-frame]:ring-1 in-data-[custom-frame]:ring-border"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className={badge}>{i + 1}</span>
                {t(i === notes.length ? "annotations.new" : "annotations.edit")}
              </div>
              <Textarea
                aria-label={t("annotations.text")}
                ref={input}
                value={note.text}
                dir="auto"
                rows={2}
                placeholder={t("annotations.placeholder")}
                className="max-h-28 min-h-14 max-md:[@media(max-height:580px)]:max-h-14 resize-none border-0 bg-transparent px-0 focus-visible:ring-0 dark:bg-transparent in-data-[custom-frame]:my-2 in-data-[custom-frame]:px-2"
                onChange={(event) =>
                  state.edit({
                    index: i,
                    note: {
                      ...note,
                      text: event.target.value.replaceAll("\ufffc", ""),
                    },
                  })
                }
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    event.shiftKey ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  event.preventDefault();
                  if (!event.repeat) state.save();
                }}
              />
              <div className="flex items-center justify-end gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-9 md:h-7"
                  onClick={state.cancel}
                >
                  {t("annotations.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className={`h-9 md:h-7 ${annotationAction}`}
                  disabled={!note.text.trim()}
                  onClick={state.save}
                >
                  {t(
                    i === notes.length ? "annotations.add" : "annotations.save",
                  )}
                  <CornerDownLeft
                    aria-hidden="true"
                    className="max-md:hidden"
                  />
                </Button>
              </div>
            </li>
          ) : (
            <li
              key={i}
              ref={selected === i ? active : undefined}
              data-active={selected === i}
              className="group/note flex items-start rounded-xl data-[active=true]:bg-(--mark)/15 hover:bg-foreground/5"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-start gap-2 rounded-lg p-2 text-left leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                disabled={!!editor || saving}
                aria-pressed={selected === i}
                onClick={() => state.select(i)}
              >
                <span className={badge}>{i + 1}</span>
                <span
                  dir="auto"
                  className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {note.text}
                </span>
              </button>
              <div className="flex items-center text-muted-foreground md:pt-1 pointer-fine:opacity-0 pointer-fine:group-hover/note:opacity-100 pointer-fine:group-focus-within/note:opacity-100 pointer-fine:group-data-[active=true]/note:opacity-100">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className={iconSize}
                  disabled={!!editor || saving}
                  aria-label={t("annotations.editNumber", { number: i + 1 })}
                  onClick={() => state.begin(note, i)}
                >
                  <Pencil />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className={iconSize}
                  disabled={!!editor || saving}
                  aria-label={t("annotations.remove", { number: i + 1 })}
                  onClick={() => state.change(notes.filter((_, n) => n !== i))}
                >
                  <Trash2 />
                </Button>
              </div>
            </li>
          ),
        )}
      </ol>
      <footer className="shrink-0 border-t px-4 py-3 text-xs leading-4 text-muted-foreground not-[:has([role=alert])]:[@media(max-height:580px)]:hidden">
        {state.limit || state.error ? (
          <p role="alert" className="font-medium text-foreground">
            {t(state.limit ?? state.error ?? "")}
          </p>
        ) : (
          <>
            <p>{t("annotations.hint")}</p>
            {!!notes.length && !editor && <p>{t("annotations.result")}</p>}
          </>
        )}
      </footer>
    </aside>
  );
}
