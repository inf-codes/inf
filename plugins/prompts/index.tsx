import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useInsertDraft,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { BookOpen } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ActivityButton } from "../workbench/activity";
import { Browser } from "./browser";
import { Editor } from "./editor";
import {
  archive,
  type Draft,
  destinations,
  edit,
  failure,
  prompts,
  save,
} from "./model";

function Panel({
  title,
  children,
  inserted,
}: {
  title: string;
  children: ReactNode;
  inserted?: { current: boolean };
}) {
  const { t } = useTranslation("prompts");
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <DialogContent
      closeLabel={t("close")}
      initialFocus={() =>
        window.matchMedia("(pointer: coarse)").matches ? heading.current : true
      }
      finalFocus={() => !inserted?.current}
      className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto overscroll-contain rounded-2xl border border-transparent bg-popover p-4 shadow-xl motion-reduce:animate-none sm:max-w-md"
    >
      <DialogHeader className="shrink-0 pr-8">
        <DialogTitle
          ref={heading}
          tabIndex={-1}
          className="leading-6 font-semibold outline-none"
        >
          {title}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {t(inserted ? "pickerHint" : "hint")}
        </DialogDescription>
      </DialogHeader>
      {children}
    </DialogContent>
  );
}

function Library(context: PluginContext) {
  const { t } = useTranslation("prompts");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ReturnType<typeof failure> | null>(null);
  // Closing a panel must not replace a draft with the next incoming snapshot.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [archived, setArchived] = useState(false);
  const { state, dispatch } = context;
  const rows = useMemo(
    () => (open ? prompts({ state, dispatch }) : []),
    [open, state, dispatch],
  );
  const targets = destinations(context.state);
  const reviewing = draft && error === "unknown";
  const editing = draft && !reviewing;

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        event.code !== "KeyL" ||
        !(event.ctrlKey || event.metaKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.isComposing ||
        event.defaultPrevented ||
        event.repeat ||
        document.querySelector('[role="dialog"]')
      )
        return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  function change(next: Draft | null) {
    setDraft(next);
    if (
      !draft?.original ||
      next?.original?.key !== draft.original.key ||
      error !== "conflict"
    )
      setError(null);
  }

  async function mutate(action: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await action();
      if (draft && !draft.original) setArchived(false);
      setDraft(null);
    } catch (reason) {
      const code = failure(reason);
      if (code === "unknown" && draft && !draft.original) setArchived(false);
      setError(
        code === "conflict" && draft && !draft.original ? "failed" : code,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <ActivityButton
        label={t("title")}
        icon={BookOpen}
        onClick={() => setOpen(true)}
        active={open}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <Panel
          title={t(
            editing ? (draft.original ? "editTitle" : "createTitle") : "title",
          )}
        >
          {editing ? (
            <Editor
              draft={draft}
              rows={rows}
              targets={targets}
              pending={pending}
              error={error}
              change={change}
              onSave={() => void mutate(() => save(context, draft))}
            />
          ) : (
            <>
              {reviewing ? (
                <div
                  role="alert"
                  className="grid justify-items-start gap-2 text-sm text-muted-foreground [overflow-wrap:anywhere]"
                >
                  {t("check", { node: draft.nodeId })}
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-10 sm:min-h-8"
                    onClick={() => setError(null)}
                  >
                    {t("resume")}
                  </Button>
                </div>
              ) : pending ? (
                <span className="sr-only" role="status">
                  {t("saving")}
                </span>
              ) : error ? (
                <p role="alert" className="text-sm text-muted-foreground">
                  {t(error === "conflict" ? "archiveConflict" : error)}
                </p>
              ) : (
                !targets.length && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {t("noMachine")}
                  </p>
                )
              )}
              <Browser
                rows={rows}
                choose={(row) => change(edit(row))}
                manage={{
                  locked: pending || !!reviewing,
                  archived,
                  setArchived,
                  archive: (row) => void mutate(() => archive(row)),
                  create: targets.length
                    ? () => change({ nodeId: targets[0], title: "", text: "" })
                    : undefined,
                }}
              />
            </>
          )}
        </Panel>
      </Dialog>
    </>
  );
}

function Picker(context: PluginContext) {
  const { t } = useTranslation("prompts");
  const insert = useInsertDraft();
  const [open, setOpen] = useState(false);
  const inserted = useRef(false);
  if (!insert) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-10 text-muted-foreground transition-colors hover:bg-accent sm:size-8"
              aria-label={t("insert")}
              aria-haspopup="dialog"
              onClick={() => {
                inserted.current = false;
                setOpen(true);
              }}
            >
              <BookOpen strokeWidth={1.65} aria-hidden="true" />
            </Button>
          }
        />
        <TooltipContent>{t("insert")}</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={setOpen}>
        <Panel title={t("insert")} inserted={inserted}>
          <Browser
            rows={open ? prompts(context) : []}
            choose={(row) => {
              inserted.current = true;
              insert(row.item.text);
              setOpen(false);
            }}
          />
        </Panel>
      </Dialog>
    </>
  );
}

export default {
  id: "prompts",
  slot: "activityBar",
  Component: Library,
  contributions: { "composer-actions": Picker },
} satisfies Plugin;
