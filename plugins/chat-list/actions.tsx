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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  LoaderCircle,
  PencilLine,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { type ReactNode, useId, useRef, useState } from "react";
import { Rename } from "../chats";
import type { ChatRow } from "../chats/model";
import { confirmation, useDeleteConfirmation } from "./confirmation";

type Operation = "archive" | "restore" | "delete";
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
  children,
}: {
  row: ChatRow;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat-list");
  const trigger = useRef<HTMLButtonElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const focusTarget = useRef<HTMLElement | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [dialog, setDialog] = useState<"delete" | "rename">();
  const confirm = dialog === "delete";
  const [menu, setMenu] = useState<"context" | "dropdown">();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure>();
  const [skip, setSkip] = useState(false);
  const skipId = useId();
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

  function items(context: boolean) {
    const Item = context ? ContextMenuItem : DropdownMenuItem;
    const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator;
    return (
      <>
        <Item
          disabled={disabled}
          className={itemClass}
          onClick={() => {
            setError(undefined);
            setDialog("rename");
          }}
        >
          <PencilLine aria-hidden="true" />
          {t("rename")}
        </Item>
        <Item
          disabled={disabled}
          className={itemClass}
          onClick={() => void run(archived ? "restore" : "archive")}
        >
          <ArchiveIcon aria-hidden="true" />
          {t(archived ? "restore" : "archive")}
        </Item>
        <Separator />
        <Item
          disabled={disabled}
          className={itemClass}
          variant="destructive"
          onClick={() => void run("delete")}
        >
          <Trash2 aria-hidden="true" />
          {t(ask ? "delete" : "deleteForever")}
        </Item>
      </>
    );
  }

  return (
    <>
      <ContextMenu
        open={menu === "context"}
        onOpenChange={(open) => {
          if (open)
            focusTarget.current = area.current?.querySelector("button") ?? null;
          setMenu((current) =>
            open ? "context" : current === "context" ? undefined : current,
          );
        }}
      >
        <ContextMenuTrigger
          ref={area}
          className="group relative min-w-0"
          onKeyDown={(event) => {
            if (
              event.key !== "ContextMenu" &&
              !(event.key === "F10" && event.shiftKey)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            if (!disabled) {
              focusTarget.current = event.target as HTMLElement;
              setMenu("dropdown");
            }
          }}
          onClickCapture={(event) => {
            if (menu === "context") {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          {children}
          <DropdownMenu
            modal={false}
            open={menu === "dropdown"}
            onOpenChange={(open) => {
              if (open) focusTarget.current = trigger.current;
              setMenu((current) =>
                open
                  ? "dropdown"
                  : current === "dropdown"
                    ? undefined
                    : current,
              );
            }}
          >
            <DropdownMenuTrigger
              disabled={pending || !row.online}
              render={
                <Button
                  ref={trigger}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute right-1 top-7 size-10 -translate-y-1/2 text-muted-foreground hover:text-foreground aria-expanded:opacity-100 focus-visible:opacity-100 md:pointer-fine:size-7 md:pointer-fine:opacity-0 md:pointer-fine:group-hover:opacity-100 md:pointer-fine:group-focus-within:opacity-100"
                  aria-label={label}
                  title={label}
                />
              }
            >
              {pending ? (
                <LoaderCircle
                  aria-hidden="true"
                  className="size-4 animate-spin"
                />
              ) : (
                <Ellipsis aria-hidden="true" className="size-4" />
              )}
            </DropdownMenuTrigger>

            <DropdownMenuContent
              aria-label={label}
              align="end"
              className={menuClass}
              finalFocus={dialog ? false : focusTarget}
            >
              {items(false)}
            </DropdownMenuContent>
          </DropdownMenu>
        </ContextMenuTrigger>
        <ContextMenuContent
          aria-label={label}
          className={menuClass}
          finalFocus={dialog ? false : focusTarget}
        >
          {items(true)}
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
