import up from "@iconify-icons/ph/arrow-bend-left-up";
import tree from "@iconify-icons/ph/tree-structure";
import { useRelations } from "@inf.codes/plugin-inf-control/relations";
import { Button } from "@inf.codes/ui/components/button";
import {
  Laptop,
  MessageCirclePlus,
  MessageSquare,
} from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import {
  type Chat,
  errorMessage,
  Icon,
  type Selection,
  type Snapshot,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { Status, statusLabel } from "./appearance";
import { date } from "./directory";

type Identity = Snapshot["identity"];
type Request = (params: {
  chatId: string;
  workspaceId: string;
  operationId: string;
}) => Promise<Chat>;

// Both entry points share a receipt. A lost response can be retried from
// either menu without creating a second chat on a remote computer.
const attempts = new Map<string, { id: string; pending?: Promise<Chat> }>();

export function useCreateSubchat(
  context: Selection,
  fail: (message: string) => void,
) {
  const { state, selected } = useCore();
  const active = useRef(true);
  const [creating, setCreating] = useState(false);
  const current = useRef(0);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      current.current++;
    };
  }, [
    state?.identity.networkId,
    state?.identity.nodeId,
    selected,
    context.chat?.id,
    context.draft?.id,
  ]);

  async function create(
    chat: Chat,
    peer: string | null,
    identity: Identity,
    request: Request,
    onOpen?: () => void,
  ) {
    if (creating || chat.archived) return;
    const generation = current.current;
    const key = JSON.stringify([
      identity.networkId,
      identity.nodeId,
      peer,
      chat.id,
    ]);
    if (!attempts.has(key))
      attempts.set(key, {
        id:
          crypto.randomUUID?.() ??
          crypto.getRandomValues(new Uint32Array(4)).join("-"),
      });
    const attempt = attempts.get(key);
    if (!attempt) return;
    setCreating(true);
    fail("");
    try {
      attempt.pending ??= request({
        chatId: chat.id,
        workspaceId: chat.workspaceId,
        operationId: attempt.id,
      });
      const child = await attempt.pending;
      if (
        child.parentChatId !== chat.id ||
        child.workspaceId !== chat.workspaceId
      )
        throw Error("The computer returned an unrelated chat.");
      attempts.delete(key);
      if (generation !== current.current) return;
      onOpen?.();
      context.openChat(child.id, peer);
    } catch (reason) {
      attempt.pending = undefined;
      if (attempts.size > 64) {
        for (const [id, entry] of attempts) {
          if (!entry.pending && id !== key) {
            attempts.delete(id);
            break;
          }
        }
      }
      if (generation === current.current) fail(errorMessage(reason));
    } finally {
      if (active.current) setCreating(false);
    }
  }
  return { creating, create };
}

export function Subchats(context: Selection) {
  const { t: tr } = useI18n("ui");
  const { state, selected, plugin, error: disconnected } = useCore();
  const { chat } = context;
  const [open, setOpen] = useState(false);
  const remote = useRelations(chat?.id, open);
  const [error, fail] = useState("");
  const { create, creating } = useCreateSubchat(context, fail);
  useLayoutEffect(() => {
    setOpen(false);
    fail("");
  }, [chat?.id, state?.identity.nodeId, state?.identity.networkId]);
  if (!state || !chat) return null;
  const localParent =
    chat.parentChatId &&
    state.chats.find(
      (item) =>
        item.id === chat.parentChatId && item.workspaceId === chat.workspaceId,
    );
  const parent = localParent
    ? { id: localParent.id, title: localParent.title, peer: selected }
    : remote.parent && { ...remote.parent, title: remote.parent.name };
  const children = state.chats
    .filter(
      (item) =>
        item.parentChatId === chat.id &&
        item.workspaceId === chat.workspaceId &&
        !item.archived,
    )
    .sort((a, b) => date(b) - date(a))
    .map((child) => ({
      id: child.id,
      title: child.title,
      peer: selected,
      name: "",
    }))
    .concat(remote.children);
  if (chat.archived && !parent && !children.length) return null;
  // Keep requests reachable when the phone drawer is closed.
  const waiting = new Set(
    disconnected
      ? []
      : state.turns
          .filter((turn) => turn.status === "waiting_for_input")
          .map((turn) => turn.chatId),
  );
  const attention = children.some((child) => waiting.has(child.id));
  const back = parent
    ? [tr("Back to parent chat"), parent.title].join(" · ")
    : "";
  return (
    <>
      {parent && (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          title={back}
          aria-label={back}
          className="text-dim max-[721px]:size-9 max-[480px]:hidden"
          onClick={() => context.openChat(parent.id, parent.peer)}
        >
          <Icon glyph={up} size={16} />
        </Button>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title={tr("Subchats")}
              aria-label={tr("Subchats")}
              aria-description={
                attention ? statusLabel("waiting", tr) : undefined
              }
              className="relative text-dim max-[721px]:size-9"
            />
          }
        >
          <Icon glyph={tree} size={16} />
          {children.length > 0 && (
            <span
              data-chat-attention={attention || undefined}
              className="absolute -end-0.5 -bottom-0.5 rounded-full bg-muted px-1 text-[10px] font-medium leading-3 tabular-nums text-foreground"
            >
              {children.length}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="max-h-[min(60dvh,26rem)] max-w-[calc(100vw-1rem)] gap-1 overflow-y-auto overscroll-contain p-1.5"
        >
          <PopoverTitle className="px-2 pt-1 text-xs text-muted-foreground">
            {tr("Subchats")}
          </PopoverTitle>
          {parent && (
            <Button
              type="button"
              variant="ghost"
              aria-label={back}
              className="h-10 w-full min-w-0 shrink-0 justify-start px-2 text-[13px] min-[480px]:hidden"
              onClick={() => context.openChat(parent.id, parent.peer)}
            >
              <Icon glyph={up} size={16} />
              <span className="text-muted-foreground">{tr("Parent")}</span>
              <bdi className="truncate">{parent.title}</bdi>
            </Button>
          )}
          {!chat.archived && (
            <Button
              type="button"
              variant="ghost"
              disabled={creating}
              className="h-10 w-full shrink-0 justify-start px-2 text-[13px] md:pointer-fine:h-8"
              onClick={() =>
                void create(
                  chat,
                  selected,
                  state.identity,
                  (params) =>
                    plugin<Chat>("inf.conversation", "subchat", params),
                  () => setOpen(false),
                )
              }
            >
              <MessageCirclePlus /> {tr("New subchat")}
            </Button>
          )}
          {error && (
            <p role="alert" className="px-2 text-xs wrap-anywhere text-danger">
              {error}
            </p>
          )}
          {children.length > 0 && (
            <div className="border-t border-border pt-1">
              {children.map((child) => (
                <Button
                  type="button"
                  variant="ghost"
                  key={JSON.stringify([child.peer, child.id])}
                  aria-label={[child.title, child.name]
                    .filter(Boolean)
                    .join(" · ")}
                  aria-description={
                    waiting.has(child.id)
                      ? statusLabel("waiting", tr)
                      : undefined
                  }
                  className="h-10 w-full min-w-0 justify-start px-2 text-[13px] font-normal md:pointer-fine:h-8"
                  title={child.title}
                  onClick={() => {
                    setOpen(false);
                    context.openChat(child.id, child.peer);
                  }}
                >
                  {child.name ? (
                    <Laptop className="text-muted-foreground" />
                  ) : (
                    <MessageSquare className="text-muted-foreground" />
                  )}
                  <bdi className="flex-1 truncate text-start">
                    {child.title}
                  </bdi>
                  {child.name && (
                    <span className="max-w-[40%] truncate text-xs text-muted-foreground">
                      {child.name}
                    </span>
                  )}
                  {waiting.has(child.id) && (
                    <Status status="waiting_for_input" />
                  )}
                </Button>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
