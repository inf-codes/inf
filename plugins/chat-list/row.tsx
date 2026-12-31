import branchIcon from "@iconify-icons/ph/git-branch";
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
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  Archive,
  ArchiveRestore,
  Bot,
  Ellipsis,
  Folder,
  Monitor,
  PencilLine,
  Pin,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { Selection } from "@inf.codes/ui/components/selection";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { Icon, Slot } from "@inf.codes/ui-runtime";
import { useEffect, useId, useRef, useState } from "react";
import type { useWorktreeBranches } from "./branches";
import { date, type Row } from "./directory";
import en from "./locales/worktrees.en.json";
import ru from "./locales/worktrees.ru.json";

export const confirmDeleteKey = "inf.codes.chat-list.confirm-delete";
function confirmDeletion() {
  try {
    return localStorage.getItem(confirmDeleteKey) !== "false";
  } catch {
    return true;
  }
}
const itemClass =
  "min-h-10 gap-2 px-2 text-(length:--text-ui) md:pointer-fine:min-h-8";
const menuClass = "w-fit min-w-44 max-w-[calc(100vw-2rem)]";

function LastAgent({
  label,
  providerId,
}: {
  label: string;
  providerId: string;
}) {
  const icon = providerMark(providerId);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={label} />}
        className="inline-flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5"
      >
        {icon ?? <Bot aria-hidden="true" />}
      </TooltipTrigger>
      <TooltipContent
        role="tooltip"
        className="max-w-[min(18rem,90vw)] [overflow-wrap:anywhere]"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

type Update =
  | { pinned: boolean }
  | { archived: boolean }
  | { deleted: true }
  | { title: string };
export type Action = { action: "rename" | "delete"; row: Row };
export type Change = (row: Row, update: Update, skip?: boolean) => void;

export function ChatRow({
  row,
  watchBranch,
  showComputer,
  showLocation,
  current,
  dialogOpen,
  busy,
  open,
  edit,
  change,
  local,
}: {
  row: Row;
  watchBranch: ReturnType<typeof useWorktreeBranches>;
  showComputer: boolean;
  showLocation: boolean;
  current: boolean;
  dialogOpen: boolean;
  busy: boolean;
  local: boolean;
  open(): void;
  edit(action: Action): void;
  change: Change;
}) {
  const { chat, project, source, turn } = row;
  const area = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState(false);
  const agentId = useId();
  const ask = !menu || confirmDeletion();
  const archived = !!chat.archived;
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  const label = ["Actions for", chat.title].join(" ");
  const disabled = busy || source.offline;
  const time = date(chat);
  const updated = time
    ? new Date(time).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
  const location = [project?.name ?? "No project", source.name].join(" · ");
  const tree = project?.worktree;
  const key = tree && !source.offline ? project.key : undefined;
  const [branch, setBranch] = useState<string | null>(null);
  useEffect(() => {
    setBranch(null);
    if (!key || !area.current) return;
    return watchBranch(area.current, {
      key,
      peer: source.peer,
      workspaceId: chat.workspaceId,
      update: setBranch,
    });
  }, [watchBranch, key, source.peer, chat.workspaceId]);
  const labels =
    typeof navigator !== "undefined" && navigator.language?.startsWith("ru")
      ? ru
      : en;
  const details = tree
    ? [
        `${labels.worktree} · ${project.workspace.path}`,
        branch && `${labels.branch} · ${branch}`,
      ]
        .filter(Boolean)
        .join("\n")
    : undefined;
  const lastAgent = turn
    ? [
        "Last agent",
        source.index.providers.get(turn.providerId)?.name ?? turn.providerId,
      ].join(" — ")
    : undefined;
  const active =
    turn?.status === "running" || turn?.status === "waiting_for_input";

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
    <ContextMenu
      open={menu}
      onOpenChange={(open) => {
        if (open) {
          if (source.offline || busy) return;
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
        aria-busy={busy || undefined}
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
        <Button
          variant="ghost"
          className="relative isolate h-auto min-h-11 min-w-0 w-full flex-col items-stretch gap-0.5 border-0 px-2 py-2 text-start font-medium whitespace-normal hover:bg-accent/65 md:pointer-fine:min-h-9 md:pointer-fine:py-[7px]"
          aria-keyshortcuts="Shift+F10 ContextMenu"
          aria-description={[location, details, updated]
            .filter(Boolean)
            .join(" · ")}
          aria-current={current ? "page" : undefined}
          aria-label={chat.title}
          data-chat-result=""
          disabled={source.offline}
          onClick={open}
        >
          {current && <Selection group="current-chat" />}
          <span className="flex min-w-0 items-center gap-1.5 pe-9 text-[0.9375rem] leading-5 md:pointer-fine:pe-7 md:pointer-fine:text-sm md:pointer-fine:leading-[18px]">
            {turn && (active || turn.status === "failed") && (
              <span
                title={turn.providerId}
                className={`size-1.5 shrink-0 rounded-full ${active ? "bg-brand" : turn.status === "failed" ? "bg-danger" : "bg-muted-foreground/40"}`}
              />
            )}
            <span className="truncate" dir="auto" title={chat.title}>
              {chat.title}
            </span>
            {turn && lastAgent && (
              <LastAgent label={lastAgent} providerId={turn.providerId} />
            )}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-4 font-normal text-muted-foreground md:pointer-fine:text-xs">
            {showLocation && (!tree || tree.project) && (
              <>
                <Folder className="size-3.5" aria-hidden="true" />
                <span className="truncate">
                  {tree?.project ?? project?.name ?? "No project"}
                </span>
              </>
            )}
            {tree && (
              <Tooltip>
                <TooltipTrigger
                  render={<span data-chat-worktree="" />}
                  className="inline-flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 text-foreground/80"
                >
                  <Icon glyph={branchIcon} size={14} />
                  <bdi dir="ltr" className="truncate">
                    {tree.name}
                  </bdi>
                </TooltipTrigger>
                <TooltipContent
                  role="tooltip"
                  className="max-w-[min(22rem,90vw)] whitespace-pre-line [overflow-wrap:anywhere]"
                >
                  <bdi dir="ltr">{details}</bdi>
                </TooltipContent>
              </Tooltip>
            )}
            {((showLocation && showComputer) || source.offline) && (
              <>
                <Monitor className="size-3.5" />
                <span className="truncate">{source.name}</span>
              </>
            )}
            {source.offline ? (
              <span className="shrink-0">Offline</span>
            ) : (
              !showLocation &&
              !!time && (
                <time
                  className="truncate tabular-nums"
                  dateTime={new Date(time).toISOString()}
                  title={updated}
                >
                  {tree
                    ? new Date(time).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })
                    : updated}
                </time>
              )
            )}
          </span>
        </Button>
        {local && <Slot name="chat-list.row.actions/v1" context={{ chat }} />}

        <Button
          ref={more}
          type="button"
          variant="ghost"
          size="icon"
          className="absolute end-0.5 top-0.5 h-9 w-10 rounded-md text-muted-foreground hover:bg-foreground/10 md:pointer-fine:h-7 md:pointer-fine:w-8"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={menu}
          disabled={source.offline}
          aria-disabled={busy || undefined}
          onClick={(event) => {
            if (busy) return;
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
        finalFocus={dialogOpen ? false : focusTarget}
      >
        <div
          id={agentId}
          className="grid max-w-60 gap-0.5 px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]"
        >
          <strong dir="auto" className="font-medium text-foreground">
            {chat.title}
          </strong>
          <bdi>{location}</bdi>
          {details && (
            <bdi dir="ltr" className="whitespace-pre-line">
              {details}
            </bdi>
          )}

          {lastAgent && <span>{lastAgent}</span>}
          {!!time && (
            <time dateTime={new Date(time).toISOString()}>{updated}</time>
          )}
        </div>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          onClick={() => {
            edit({ action: "rename", row });
          }}
        >
          <PencilLine aria-hidden="true" />
          Rename
        </ContextMenuItem>

        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          onClick={() => change(row, { pinned: !chat.pinned })}
        >
          <Pin aria-hidden="true" />
          {chat.pinned ? "Unpin" : "Pin"}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          onClick={() => change(row, { archived: !archived })}
        >
          <ArchiveIcon aria-hidden="true" />
          {archived ? "Restore" : "Archive"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          variant="destructive"
          onClick={() =>
            ask
              ? edit({ action: "delete", row })
              : change(row, { deleted: true })
          }
        >
          <Trash2 aria-hidden="true" />
          {ask ? "Delete…" : "Delete permanently"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function EditChat({
  action,
  row,
  close,
  change,
  error,
  busy,
}: Action & { close(): void; change: Change; error: string; busy: boolean }) {
  const [title, setTitle] = useState(row.chat.title);
  const [skip, setSkip] = useState(false);
  const skipId = useId();
  const rename = action === "rename";
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogContent showCloseButton={false}>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && (!rename || title.trim()))
              change(
                row,
                rename ? { title: title.trim() } : { deleted: true },
                !rename && skip,
              );
          }}
        >
          <DialogTitle>{rename ? "Rename chat" : "Delete chat?"}</DialogTitle>
          {rename ? (
            <Input
              aria-label="Chat title"
              required
              maxLength={200}
              disabled={busy}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          ) : (
            <>
              <p className="wrap-anywhere text-sm">
                This will permanently delete "{row.chat.title}" and all its
                messages from {row.source.name}. This cannot be undone.
              </p>
              <Label
                htmlFor={skipId}
                className="min-h-8 gap-2 text-(length:--text-ui) font-normal"
              >
                <Checkbox
                  id={skipId}
                  checked={skip}
                  onCheckedChange={setSkip}
                  disabled={busy}
                />
                Don't ask again
              </Label>
            </>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere text-sm text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              disabled={busy}
              variant="ghost"
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={busy || (rename && !title.trim())}
              variant={rename ? "default" : "destructive"}
            >
              {rename ? "Save" : "Delete permanently"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
