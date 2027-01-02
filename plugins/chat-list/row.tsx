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
  Folder,
  MessageCirclePlus,
  MessageSquare,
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
import { Icon, Slot, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useId, useRef, useState } from "react";
import {
  AgentIcon,
  age,
  ProjectLabel,
  Status,
  statusLabel,
} from "./appearance";
import type { useWorkspaceBranches } from "./branches";
import { date, type Row } from "./directory";

export const confirmDeleteKey = "inf.codes.chat-list.confirm-delete";
function confirmDeletion() {
  try {
    return localStorage.getItem(confirmDeleteKey) !== "false";
  } catch {
    return true;
  }
}
const itemClass =
  "min-h-10 px-2 pointer-fine:min-h-7 [&_svg]:size-3.5 [&_svg]:opacity-70 data-highlighted:[&_svg]:opacity-100";
const menuClass =
  "w-fit min-w-40 max-w-[calc(100vw-2rem)] rounded-[12px] p-1 shadow-md [--destructive:var(--danger)]";
let lastTimestamp: { locale: string; format: Intl.DateTimeFormat } | undefined;
function timestamp(locale: string, time: number) {
  if (lastTimestamp?.locale !== locale)
    lastTimestamp = {
      locale,
      format: new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    };
  return lastTimestamp.format.format(time);
}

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
  now,
  watchBranch,
  showComputer,
  showLocation,
  compact,
  condensed,
  withBadges,
  current,
  dialogOpen,
  busy,
  open,
  subchat,
  edit,
  change,
  local,
}: {
  row: Row;
  now: number;
  watchBranch: ReturnType<typeof useWorkspaceBranches>;
  showComputer: boolean;
  showLocation: boolean;
  compact: boolean;
  condensed: boolean;
  withBadges: boolean;
  current: boolean;
  dialogOpen: boolean;
  busy: boolean;
  local: boolean;
  open(): void;
  subchat(): void;
  edit(action: Action): void;
  change: Change;
}) {
  const { t: tr, locale } = useI18n("ui");
  const { t: worktreeLabel } = useI18n("worktrees");
  const { chat, project, source, turn } = row;
  const area = useRef<HTMLDivElement>(null);
  const chatButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const ask = !menu || confirmDeletion();
  const archived = !!chat.archived;
  const ArchiveIcon = archived ? ArchiveRestore : Archive;
  const label = tr("Actions for {title}", { title: chat.title });
  const disabled = busy || source.offline;
  const time = date(chat);
  const updated = time ? timestamp(locale, time) : "";
  const location = [project?.name ?? tr("No project"), source.name].join(" · ");
  const tree = project?.worktree;
  const key = project?.branchKey;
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
  const details = [
    tree && `${worktreeLabel("worktree")} · ${project.workspace.path}`,
    branch && `${worktreeLabel("branch")} · ${branch}`,
  ]
    .filter(Boolean)
    .join("\n");
  const lastAgent = turn
    ? [
        "Last agent",
        source.index.providers.get(turn.providerId)?.name ?? turn.providerId,
      ].join(" — ")
    : undefined;
  const status = source.offline ? "offline" : turn?.status;
  const description = [
    location,
    details,
    statusLabel(status, tr),
    lastAgent,
    updated,
  ]
    .filter(Boolean)
    .join(" · ");
  const title = (
    <bdi
      className={`col-span-full min-w-0 truncate text-foreground/90 leading-5 ${compact ? "flex-1 text-sm md:pointer-fine:text-[0.8125rem]" : "text-[0.9375rem] md:pointer-fine:text-sm"}`}
      dir="auto"
      title={condensed ? [chat.title, description].join("\n") : chat.title}
    >
      {chat.title}
    </bdi>
  );

  const worktree = tree && (
    <Tooltip>
      <TooltipTrigger
        render={<span data-chat-worktree="" />}
        className="inline-flex min-w-0 items-center gap-1 font-normal"
      >
        <Folder className="size-3.5" />
        <bdi dir="ltr" className="truncate font-mono">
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
  );

  function openAtRow() {
    const trigger = area.current;
    if (!trigger || disabled) return;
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
        if (open && disabled) return;
        setMenu(open);
      }}
    >
      <ContextMenuTrigger
        ref={area}
        className="relative col-span-full row-start-1 grid min-w-0 grid-cols-subgrid"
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
          openAtRow();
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
          ref={chatButton}
          variant="ghost"
          className={`relative isolate col-span-full grid h-auto min-h-11 min-w-0 w-full grid-cols-subgrid items-center gap-x-0 gap-y-0.5 rounded-md border-0 text-start text-xs font-medium text-muted-foreground hover:bg-foreground/[0.045] hover:text-muted-foreground md:pointer-fine:text-[0.6875rem] ${compact ? "px-1.5 py-1 md:pointer-fine:min-h-7" : "px-2.5 py-2"}`}
          data-chat-child={compact ? (status ?? "idle") : undefined}
          title={compact && details ? details : undefined}
          aria-keyshortcuts="Shift+F10 ContextMenu"
          aria-description={description}
          aria-current={current ? "page" : undefined}
          aria-label={chat.title}
          data-chat-result=""
          data-condensed={condensed || undefined}
          disabled={source.offline}
          onClick={open}
        >
          {/* WebKit shrinks subgrid tracks when a direct child is inserted.
              Keep this line static so the highlight still covers the button. */}
          <span className="col-span-full flex min-w-0 items-center justify-between gap-2 rounded-[inherit] leading-5">
            {current && (
              <Selection group="current-chat" className="chat-highlight" />
            )}
            {condensed ? (
              <>
                {turn && lastAgent ? (
                  <LastAgent label={lastAgent} providerId={turn.providerId} />
                ) : (
                  <MessageSquare
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                )}
                {title}
              </>
            ) : compact ? (
              <>
                <AgentIcon provider={turn?.providerId} />
                {title}
              </>
            ) : showLocation ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <ProjectLabel
                  project={project}
                  name={tree?.project ?? project?.name ?? "No project"}
                />
                {worktree}
              </span>
            ) : (
              title
            )}
            {status && status !== "completed" ? (
              <Status status={status} />
            ) : time ? (
              <time
                className="shrink-0 font-medium tabular-nums"
                dateTime={new Date(time).toISOString()}
                title={updated}
              >
                {age(time, now, tr)}
              </time>
            ) : null}
          </span>
          {!compact && showLocation && title}
          {((!compact && !condensed) || tree || withBadges) && (
            <>
              <span className="col-start-1 flex min-h-4 min-w-0 items-center gap-1.5 leading-4">
                {!showLocation && worktree}
                {branch && (
                  <span
                    data-chat-branch=""
                    className="inline-flex min-w-0 items-center gap-1"
                    title={details}
                  >
                    <Icon glyph={branchIcon} size={13} />
                    <bdi dir="ltr" className="truncate font-mono">
                      {branch}
                    </bdi>
                  </span>
                )}
                {!compact &&
                  ((showLocation && showComputer) ||
                    source.offline ||
                    (!tree && !branch)) && (
                    <bdi className="min-w-0 truncate" title={source.name}>
                      {source.name}
                    </bdi>
                  )}
              </span>
              {!compact && !condensed && (
                <span className="col-start-4 flex items-center gap-1.5 ps-1.5 text-muted-foreground/80">
                  <span title={source.name}>
                    <Monitor className="size-3.5" />
                  </span>
                  {turn && lastAgent && (
                    <LastAgent label={lastAgent} providerId={turn.providerId} />
                  )}
                </span>
              )}
            </>
          )}
        </Button>
        <button
          type="button"
          className="sr-only"
          tabIndex={-1}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={menu}
          disabled={disabled}
          onClick={openAtRow}
        />
      </ContextMenuTrigger>
      {local && (
        <div className="col-span-full flex min-w-0 flex-wrap empty:hidden">
          <Slot name="chat-list.row.actions/v1" context={{ chat }} />
        </div>
      )}
      <ContextMenuContent
        aria-label={label}
        aria-description={description}
        side={
          menu && document.documentElement.dataset.verticalBar === "right"
            ? "left"
            : "right"
        }
        className={menuClass}
        finalFocus={dialogOpen ? false : chatButton}
      >
        {!archived && (
          <ContextMenuItem
            disabled={disabled}
            className={itemClass}
            onClick={subchat}
          >
            <MessageCirclePlus aria-hidden="true" />
            {tr("New subchat")}
          </ContextMenuItem>
        )}
        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          onClick={() => {
            edit({ action: "rename", row });
          }}
        >
          <PencilLine aria-hidden="true" />
          {tr("Rename")}
        </ContextMenuItem>

        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          onClick={() => change(row, { pinned: !chat.pinned })}
        >
          <Pin aria-hidden="true" />
          {chat.pinned ? tr("Unpin") : tr("Pin")}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={disabled}
          className={itemClass}
          onClick={() => change(row, { archived: !archived })}
        >
          <ArchiveIcon aria-hidden="true" />
          {archived ? tr("Restore") : tr("Archive")}
        </ContextMenuItem>
        <ContextMenuSeparator className="mx-1.5 bg-foreground/10" />
        <ContextMenuItem
          disabled={disabled}
          className={`${itemClass} not-data-highlighted:[--destructive:var(--popover-foreground)]`}
          variant="destructive"
          onClick={() =>
            ask
              ? edit({ action: "delete", row })
              : change(row, { deleted: true })
          }
        >
          <Trash2 aria-hidden="true" />
          {ask ? tr("Delete…") : tr("Delete permanently")}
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
  const { t: tr } = useI18n("ui");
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
          <DialogTitle>
            {rename ? tr("Rename chat") : tr("Delete chat?")}
          </DialogTitle>
          {rename ? (
            <Input
              aria-label={tr("Chat title")}
              required
              maxLength={200}
              disabled={busy}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          ) : (
            <>
              <p className="wrap-anywhere text-sm">
                {tr(
                  'This will permanently delete "{title}" and all its messages from {device}. This cannot be undone.',
                  { title: row.chat.title, device: row.source.name },
                )}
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
                {tr("Don't ask again")}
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
              {tr("Cancel")}
            </Button>
            <Button
              type="submit"
              disabled={busy || (rename && !title.trim())}
              variant={rename ? "default" : "destructive"}
            >
              {rename ? tr("Save") : tr("Delete permanently")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
