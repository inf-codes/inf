import box from "@iconify-icons/ph/archive";
import restore from "@iconify-icons/ph/arrow-counter-clockwise";
import dots from "@iconify-icons/ph/dots-three-bold";
import folder from "@iconify-icons/ph/folder";
import pencil from "@iconify-icons/ph/pencil-simple";
import pin from "@iconify-icons/ph/push-pin";
import unpin from "@iconify-icons/ph/push-pin-slash";
import trash from "@iconify-icons/ph/trash";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import { Bot, Monitor } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { Selection } from "@inf.codes/ui/components/selection";
import { Icon, Slot } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { date, type Row } from "./directory";

type Update =
  | { pinned: boolean }
  | { archived: boolean }
  | { deleted: true }
  | { title: string };
export type Action = { action: "rename" | "delete"; row: Row };
export type Change = (row: Row, update: Update) => void;

export function ChatRow({
  row,
  showComputer,
  showLocation,
  current,
  busy,
  open,
  edit,
  change,
  local,
}: {
  row: Row;
  showComputer: boolean;
  showLocation: boolean;
  current: boolean;
  busy: boolean;
  local: boolean;
  open(): void;
  edit(action: Action): void;
  change: Change;
}) {
  const { chat, project, source, turn } = row;
  const [menu, toggle] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const stop = () => clearTimeout(hold.current);
  useEffect(() => () => clearTimeout(hold.current), []);
  const time = date(chat);
  const active =
    turn?.status === "running" || turn?.status === "waiting_for_input";
  return (
    <div
      className="group relative flex min-w-0 items-center rounded-lg focus-within:bg-accent/70"
      data-active={current || menu ? true : undefined}
    >
      <Button
        variant="ghost"
        className="relative isolate h-auto min-h-11 min-w-0 flex-1 flex-col items-stretch gap-0.5 border-0 px-2 py-2 text-start font-medium whitespace-normal hover:bg-accent/65 md:pointer-fine:min-h-9 md:pointer-fine:py-[7px]"
        aria-keyshortcuts="Shift+F10 ContextMenu"
        aria-description={[
          project?.name,
          source.name,
          time ? new Date(time).toLocaleString() : "",
        ]
          .filter(Boolean)
          .join(" · ")}
        aria-current={current ? "page" : undefined}
        aria-label={chat.title}
        data-chat-result=""
        disabled={source.offline}
        title={chat.title}
        onContextMenu={(event) => {
          event.preventDefault();
          if (source.offline) return;
          stop();
          toggle(true);
        }}
        onPointerDown={(event) => {
          held.current = false;
          if (event.pointerType === "mouse") return;
          hold.current = setTimeout(() => {
            held.current = true;
            toggle(true);
          }, 530);
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onPointerMove={stop}
        onKeyDown={(event) => {
          if (event.shiftKey && event.key === "F10") {
            event.preventDefault();
            toggle(true);
          }
        }}
        onClick={() => {
          if (!held.current) open();
          held.current = false;
        }}
      >
        {current && <Selection group="current-chat" />}
        <span className="flex min-w-0 items-center gap-1.5 pe-9 text-[0.9375rem] leading-5 md:pointer-fine:pe-7 md:pointer-fine:text-sm md:pointer-fine:leading-[18px]">
          {turn && (active || turn.status === "failed") && (
            <span
              title={turn.providerId}
              className={`size-1.5 shrink-0 rounded-full ${active ? "bg-brand" : turn.status === "failed" ? "bg-danger" : "bg-muted-foreground/40"}`}
            />
          )}
          <span className="truncate" dir="auto">
            {chat.title}
          </span>
          {turn && (
            <span
              className="inline-flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5"
              role="img"
              aria-label={["Last agent", turn.providerId].join(" — ")}
              title={turn.providerId}
            >
              {providerMark(turn.providerId) ?? <Bot className="size-3.5" />}
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-4 font-normal text-muted-foreground md:pointer-fine:text-xs">
          {showLocation && (
            <>
              <Icon glyph={folder} size={14} />
              <span className="truncate">{project?.name ?? "No project"}</span>
            </>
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
                className="shrink-0 tabular-nums"
                dateTime={new Date(time).toISOString()}
              >
                {new Date(time).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>
            )
          )}
        </span>
      </Button>
      {local && <Slot name="chat-list.row.actions/v1" context={{ chat }} />}
      <DropdownMenu open={menu} onOpenChange={toggle}>
        <DropdownMenuTrigger
          aria-label={`Actions for ${chat.title}`}
          title="Chat actions"
          disabled={busy || source.offline}
          render={
            <Button
              disabled={busy}
              size="icon-sm"
              variant="ghost"
              className="absolute top-0.5 right-0.5 text-muted-foreground size-7"
            />
          }
        >
          <Icon glyph={dots} size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem
            onClick={() => change(row, { pinned: !chat.pinned })}
          >
            <Icon glyph={chat.pinned ? unpin : pin} />
            {chat.pinned ? "Unpin" : "Pin"}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => edit({ action: "rename", row })}>
            <Icon glyph={pencil} />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => change(row, { archived: !chat.archived })}
          >
            <Icon glyph={chat.archived ? restore : box} />
            {chat.archived ? "Restore" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onClick={() => edit({ action: "delete", row })}
          >
            <Icon glyph={trash} />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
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
              change(row, rename ? { title: title.trim() } : { deleted: true });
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
            <p className="wrap-anywhere text-sm">
              Delete “{row.chat.title}” on {row.source.name}? It will disappear
              from all connected devices.
            </p>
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
              {rename ? "Save" : "Delete chat"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
