import { useTranslation } from "@inf.codes/i18n";
import { isObject } from "@inf.codes/plugin-sdk";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@inf.codes/ui/components/alert-dialog";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@inf.codes/ui/components/context-menu";
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  LoaderCircle,
  PencilLine,
  Pin,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { type ReactNode, useId, useRef, useState } from "react";
import { Rename } from "../chats";
import type { ChatRow } from "../chats/model";
import { confirmation, useDeleteConfirmation } from "./confirmation";

type Operation = "archive" | "restore" | "delete" | "pin" | "unpin";
type Failure = "busy" | "unavailable" | "uncertain" | "denied" | "failed";

export async function changeChat(
  row: ChatRow,
  operation: Operation,
): Promise<Failure | undefined> {
  if (!row.online) return "unavailable";
  const { id } = row.item;
  try {
    if (operation === "delete") {
      const result = await row.call("delete", { id });
      return result === true ? undefined : "uncertain";
    }
    if (operation === "pin" || operation === "unpin") {
      const pinned = operation === "pin";
      const result = await row.call("pin", { id, pinned });
      return isObject(result) && result.id === id && result.pinned === pinned
        ? undefined
        : "uncertain";
    }
    const archived = operation === "archive";
    const result = await row.call("archive", { id, archived });
    return isObject(result) && result.id === id && result.archived === archived
      ? undefined
      : "uncertain";
  } catch (reason) {
    switch (reason) {
      case "busy":
      case "unavailable":
        return reason;
      case "outcome_unknown":
        return "uncertain";
      case "forbidden":
        return "denied";
      default:
        return "failed";
    }
  }
}

const itemClass =
  "min-h-10 gap-2 px-2 text-(length:--text-ui) md:pointer-fine:min-h-8";
const menuClass = "w-fit min-w-44 max-w-[calc(100vw-2rem)]";

// A dismissed dialog has no decision. Keep the preference unchanged until
// the owning computer acknowledges this particular chat's deletion.
export async function requestDeletion(
  row: ChatRow,
  decision?: { skip: boolean },
  store: Pick<typeof confirmation, "get" | "set"> = confirmation,
) {
  if (!row.online) return "unavailable";
  if (!decision && store.get()) return "confirm";
  const failure = await changeChat(row, "delete");
  if (!failure && decision?.skip) store.set(false);
  return failure;
}

export function ChatActions({
  row,
  canPin,
  location,
  updated,
  lastAgent,
  worktree,
  children,
}: {
  row: ChatRow;
  canPin?: boolean;
  location: string;
  updated: string;
  lastAgent?: string;
  worktree?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat-list");
  const area = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<HTMLElement | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [dialog, setDialog] = useState<"delete" | "rename">();
  const confirm = dialog === "delete";
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure>();
  const [skip, setSkip] = useState(false);
  const skipId = useId();
  const agentId = useId();
  const ask = useDeleteConfirmation();
  const archived = !!row.item.archived;
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  const label = t("actions", { title: row.item.title, node: row.nodeId });
  const disabled = pending || !row.online;

  async function run(operation: Operation) {
    if (inFlight.current || !row.online) return;
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    const failure =
      operation === "delete"
        ? await requestDeletion(row, confirm ? { skip } : undefined)
        : await changeChat(row, operation);
    inFlight.current = false;
    setPending(false);
    if (failure === "confirm") {
      setSkip(false);
      setDialog("delete");
      return;
    }
    setError(failure);
    if (!failure) setDialog(undefined);
  }

  function openAtRow(trigger: HTMLElement | null) {
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // Base UI anchors a context menu to the event coordinates. Use the
    // focused row for keyboard and assistive technology activation.
    trigger.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 12,
        clientY: rect.bottom,
      }),
    );
  }

  return (
    <>
      <ContextMenu
        open={menu}
        onOpenChange={(open) => {
          if (open) {
            focusTarget.current =
              document.activeElement === more.current
                ? more.current
                : (area.current?.querySelector("button") ?? null);
          }
          setMenu(open);
        }}
      >
        <ContextMenuTrigger
          ref={area}
          className="relative min-w-0"
          aria-busy={pending || undefined}
          onKeyDown={(event) => {
            // Until the popup takes focus, Escape still lands on the row in
            // the phone's drawer. Dismiss only the innermost surface.
            if (
              menu &&
              event.key === "Escape" &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.stopPropagation();
              setMenu(false);
              return;
            }
            if (
              event.key !== "ContextMenu" &&
              !(event.key === "F10" && event.shiftKey)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            openAtRow(
              event.target === more.current ? more.current : area.current,
            );
          }}
          onTouchEndCapture={(event) => {
            // After a long press, WebViews can synthesize a click at the
            // release point, now occupied by the menu or a different row.
            if (menu && event.cancelable) event.preventDefault();
          }}
          onClickCapture={(event) => {
            if (menu) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          {children}
          <Button
            ref={more}
            type="button"
            variant="ghost"
            size="icon"
            className="absolute end-0.5 top-0.5 h-9 w-10 rounded-md text-muted-foreground hover:bg-foreground/10 md:pointer-fine:h-7 md:pointer-fine:w-8"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={menu}
            disabled={!row.online}
            aria-disabled={pending || undefined}
            onClick={(event) => {
              if (pending) return;
              event.currentTarget.focus({ preventScroll: true });
              openAtRow(event.currentTarget);
            }}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </ContextMenuTrigger>
        <ContextMenuContent
          aria-label={label}
          aria-describedby={agentId}
          className={menuClass}
          finalFocus={dialog ? false : focusTarget}
        >
          <div
            id={agentId}
            className="grid max-w-60 gap-0.5 px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]"
          >
            <strong dir="auto" className="font-medium text-foreground">
              {row.item.title}
            </strong>
            <bdi>{location}</bdi>
            {worktree && <bdi>{worktree}</bdi>}
            {lastAgent && <span>{lastAgent}</span>}
            <time dateTime={new Date(row.item.updatedAt).toISOString()}>
              {updated}
            </time>
          </div>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={disabled}
            className={itemClass}
            onClick={() => {
              setError(undefined);
              setDialog("rename");
            }}
          >
            <PencilLine aria-hidden="true" />
            {t("rename")}
          </ContextMenuItem>
          {canPin && (
            <ContextMenuItem
              disabled={disabled}
              className={itemClass}
              onClick={() => void run(row.item.pinned ? "unpin" : "pin")}
            >
              <Pin aria-hidden="true" />
              {t(row.item.pinned ? "unpin" : "pin")}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            disabled={disabled}
            className={itemClass}
            onClick={() => void run(archived ? "restore" : "archive")}
          >
            <ArchiveIcon aria-hidden="true" />
            {t(archived ? "restore" : "archive")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={disabled}
            className={itemClass}
            variant="destructive"
            onClick={() => void run("delete")}
          >
            <Trash2 aria-hidden="true" />
            {t(ask ? "delete" : "deleteForever")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {error && !confirm && (
        <p role="alert" className="px-2.5 pb-2 text-xs text-muted-foreground">
          {t(error)}
        </p>
      )}
      {dialog === "rename" && (
        <Rename
          chat={row}
          close={() => {
            setDialog(undefined);
            focusTarget.current?.focus();
          }}
        />
      )}
      {confirm && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !inFlight.current) {
              setDialog(undefined);
              setError(undefined);
            }
          }}
        >
          <AlertDialogContent
            className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
            initialFocus={cancel}
            finalFocus={focusTarget}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("deleteDescription", {
                  title: row.item.title,
                  node: row.nodeId,
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <Label
              htmlFor={skipId}
              className="min-h-8 gap-2 text-(length:--text-ui) font-normal"
            >
              <Checkbox
                id={skipId}
                checked={skip}
                onCheckedChange={setSkip}
                disabled={pending || error === "uncertain"}
              />
              {t("skip")}
            </Label>
            {(error || !row.online) && (
              <p role="alert" className="text-sm">
                {t(error ?? "unavailable")}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel
                ref={cancel}
                className="h-10 sm:h-8"
                disabled={pending}
              >
                {t("cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                type="button"
                className="h-10 sm:h-8"
                disabled={pending || !row.online || error === "uncertain"}
                onClick={() => void run("delete")}
              >
                {pending && (
                  <LoaderCircle
                    className="size-4 animate-spin"
                    aria-hidden="true"
                  />
                )}
                {t("deleteForever")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
