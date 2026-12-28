import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  PluginSlot,
  useChatService,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { CornerLeftUp, PencilLine, Plus } from "lucide-react";
import {
  type ContextType,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { Mascot } from "./mascot";
import {
  activeChat,
  blankDraft,
  type ChatRow,
  ComposerContext,
  canSend,
  chats,
  type Delivery,
  type Draft,
  DraftContext,
  draftKey,
  SteerContext,
  SurfaceContext,
  steerDraft,
  submitDraft,
  targets,
} from "./model";

export function Rename({ chat, close }: { chat: ChatRow; close: () => void }) {
  const { t } = useTranslation("chats");
  const [title, setTitle] = useState(chat.item.title);
  const [status, setStatus] = useState<
    "idle" | "saving" | "unknown" | "failed"
  >("idle");
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const saving = status === "saving";
  const tooLong = Array.from(title.trim()).length > 240;
  const disabled =
    !chat.online || saving || tooLong || !title.trim() || status === "unknown";

  async function submit() {
    if (disabled) return;
    setStatus("saving");
    try {
      await chat.call("rename", { id: chat.item.id, title: title.trim() });
      close();
    } catch (reason) {
      setStatus(reason === "outcome_unknown" ? "unknown" : "failed");
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={input}
        className="max-h-[85dvh] overflow-y-auto overscroll-contain border border-transparent motion-reduce:animate-none"
      >
        <DialogHeader>
          <DialogTitle>{t("rename")}</DialogTitle>
          <DialogDescription>
            {t("renameOn", { node: chat.nodeId })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor={titleId}>{t("chatTitle")}</Label>
            <Input
              id={titleId}
              ref={input}
              required
              autoComplete="off"
              disabled={saving}
              className="h-10 sm:h-8"
              value={title}
              aria-invalid={tooLong}
              onChange={(event) => setTitle(event.target.value)}
            />
            {tooLong && (
              <p role="alert" className="text-sm text-destructive">
                {t("titleLimit")}
              </p>
            )}
          </div>
          {!chat.online && (
            <p role="status">{t("disconnected", { node: chat.nodeId })}</p>
          )}
          {(status === "unknown" || status === "failed") && (
            <p role="alert" className="text-destructive">
              {t(status === "unknown" ? "unknownEdit" : "editError")}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              className="min-h-10 sm:min-h-8"
              type="button"
              variant="outline"
              disabled={saving}
              onClick={close}
            >
              {t("cancel")}
            </Button>
            <Button
              className="min-h-10 sm:min-h-8"
              type="submit"
              disabled={disabled}
            >
              {t(saving ? "saving" : "save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Toolbar(context: PluginContext) {
  const { t } = useTranslation("chats");
  const { selected, select } = useWorkbench();
  const [editing, setEditing] = useState<string>();
  const chat = activeChat(chats(context), selected);
  const service = useChatService();
  const title = chat?.item.title ?? t(selected ? "loading" : "newChat");
  if (selected?.subagent) {
    return (
      <Button
        variant="ghost"
        className="h-10 min-w-0 shrink justify-start gap-2 px-2 text-(length:--text-ui) md:h-8"
        onClick={() => select({ nodeId: selected.nodeId, id: selected.id })}
      >
        <CornerLeftUp className="size-3.5" aria-hidden="true" />
        <span className="sr-only">{t("parentChat")} </span>
        <span dir="auto" className="truncate">
          {title}
        </span>
      </Button>
    );
  }
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-1"
      data-tauri-drag-region=""
    >
      {chat && chat.item.messageCount > 0 && (
        <Mascot
          compact
          status={
            chat.online
              ? service?.turn(context.state, chat.nodeId, chat.item.id)?.status
              : undefined
          }
        />
      )}
      <h1
        className="truncate text-sm font-medium"
        title={title}
        dir="auto"
        data-tauri-drag-region=""
      >
        {title}
      </h1>
      {chat && !chat.item.archived && (
        <ActivityButton
          compact
          icon={PencilLine}
          label={t("rename")}
          disabled={!chat.online}
          onClick={() => setEditing(chat.key)}
        />
      )}
      <span className="flex-1" data-tauri-drag-region="" />
      <ActivityButton
        compact
        icon={Plus}
        label={t("newChat")}
        onClick={() => select(null)}
      />
      {chat && editing === chat.key && (
        <Rename chat={chat} close={() => setEditing(undefined)} />
      )}
    </div>
  );
}

function Editor({ state, dispatch }: PluginContext) {
  const { selected, select, destination, forget } = useWorkbench();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [target, setDestination] = useState<{
    nodeId?: string;
    projectId?: string;
  }>({});
  const seenDestination = useRef(destination);
  const known = useRef(new Map<string, { nodeId: string; id: string }>());
  const list = useMemo(() => chats({ state, dispatch }), [state, dispatch]);
  const nodes = useMemo(() => targets({ state, dispatch }), [state, dispatch]);
  const chat = useMemo(() => activeChat(list, selected), [list, selected]);
  const nodeId = selected?.nodeId ?? target.nodeId ?? nodes[0] ?? "";
  const projectId = selected ? chat?.item.projectId : target.projectId;
  const setTarget = useCallback((nodeId: string) => {
    setDestination((previous) =>
      previous.nodeId === nodeId ? previous : { nodeId },
    );
  }, []);
  useLayoutEffect(() => {
    // Only prune a previously witnessed chat on an authoritative live snapshot.
    // A create acknowledgement can arrive before the first matching snapshot.
    const retained = known.current;
    const current = new Set(
      list.map((row) => draftKey({ nodeId: row.nodeId, id: row.item.id })),
    );
    const deleted: { nodeId: string; id: string }[] = [];
    for (const [key, item] of retained) {
      const node = state.nodes[item.nodeId];
      if (
        !current.has(key) &&
        node?.online &&
        Array.isArray(node.snapshot?.plugins.chats)
      ) {
        retained.delete(key);
        deleted.push(item);
      }
    }
    for (const row of list) {
      const item = { nodeId: row.nodeId, id: row.item.id };
      retained.set(draftKey(item), item);
    }
    if (!deleted.length) return;
    forget?.(deleted);
    setDrafts((previous) => {
      const next = { ...previous };
      for (const item of deleted) delete next[draftKey(item)];
      return next;
    });
  }, [state, list, forget]);
  const online = selected ? !!chat?.online : nodes.includes(nodeId);
  const key = draftKey(selected);
  const draft = drafts[key] ?? blankDraft;
  const [annotationsBlocked, setAnnotationsBlocked] = useState(false);
  const [recording, setRecording] = useState(false);
  const locked =
    draft.status === "sending" ||
    draft.status === "unknownCreate" ||
    draft.status === "unknownSend";
  useLayoutEffect(() => {
    if (seenDestination.current === destination) return;
    seenDestination.current = destination;
    if (!destination || locked || recording) return;
    setDestination(destination);
  }, [destination, locked, recording]);
  const [delivery, setDelivery] = useState<Delivery>();
  const bind = useCallback((current: Delivery) => {
    setDelivery(current);
    return () =>
      setDelivery((previous) => (previous === current ? undefined : previous));
  }, []);
  const active = useRef({ key, draft });
  useLayoutEffect(() => {
    active.current = { key, draft };
  }, [key, draft]);

  const update = useCallback(
    (value: Draft | ((previous: Draft) => Draft)) => {
      // Typing pins the chosen node. Losing a connection must never silently
      // redirect the first message of a new conversation to a different machine.
      if (key === "new" && nodeId) setTarget(nodeId);
      setDrafts((all) => {
        const current = all[key] ?? blankDraft;
        const next = typeof value === "function" ? value(current) : value;
        return next === current ? all : { ...all, [key]: next };
      });
    },
    [key, nodeId, setTarget],
  );

  const insert = useCallback(
    (spoken: string) => {
      const phrase = spoken.trim();
      if (!phrase || active.current.key !== key) return;
      if (key === "new" && nodeId) setTarget(nodeId);
      setDrafts((all) => {
        const current = all[key] ?? blankDraft;
        if (
          current.status !== "idle" &&
          current.status !== "failed" &&
          current.status !== "uploadFailed"
        )
          return all;
        const separator = !current.text || /\s$/.test(current.text) ? "" : " ";
        const text = current.text + separator + phrase;
        return { ...all, [key]: { ...current, text, status: "idle" } };
      });
    },
    [key, nodeId, setTarget],
  );

  async function send() {
    if (recording || chat?.item.archived || selected?.subagent) return;
    if (!canSend(draft, online) || (delivery && delivery.mode !== "send"))
      return;
    const pending: Draft = { ...draft, status: "sending" };
    update(pending);
    let destination = key;
    const result = await submitDraft(
      dispatch,
      nodeId,
      selected,
      draft,
      (created) => {
        destination = draftKey(created);
        setDrafts((all) => ({
          ...all,
          [key]: blankDraft,
          [destination]: pending,
        }));
        if (active.current.key === key) select(created);
      },
      delivery,
      projectId,
    );
    setDrafts((all) => ({ ...all, [destination]: result }));
  }

  const canSteer =
    !!selected &&
    !selected.subagent &&
    !recording &&
    !draft.files?.length &&
    !draft.skills &&
    delivery?.mode === "busy" &&
    canSend(draft, online);
  const steer = useMemo<ContextType<typeof SteerContext>>(() => {
    if (!canSteer) return;
    return (action) => {
      // The button only changes as the draft becomes eligible or ineligible.
      // Submit the latest committed edit for this chat, never a render in flight.
      const current = active.current;
      if (current.key !== key) return;
      update({ ...current.draft, status: "sending" });
      void steerDraft(dispatch, nodeId, current.draft, action).then(
        (result) => {
          setDrafts((all) => ({ ...all, [key]: result }));
        },
      );
    };
  }, [canSteer, key, update, dispatch, nodeId]);
  const editable = !selected && !locked && !recording;
  const readOnly = locked || !!chat?.item.archived || !!selected?.subagent;
  const scope = useMemo<ContextType<typeof ComposerContext>>(
    () => ({
      nodeId,
      id: selected?.id,
      online,
      projectId,
      onProject: editable
        ? (id) => setDestination({ nodeId, projectId: id })
        : undefined,
      locked: readOnly,
      insert,
      voiceBusy: setRecording,
      bind,
    }),
    [nodeId, selected?.id, online, projectId, editable, readOnly, insert, bind],
  );
  const surface = useMemo(
    () => ({ chat, selected, delivery }),
    [chat, selected, delivery],
  );

  return (
    <ComposerContext value={scope}>
      <PluginSlot name="runtime" />
      <SurfaceContext value={surface}>
        <DraftContext
          value={{
            chat,
            selected,
            nodes,
            recording,
            annotationsBlocked,
            setAnnotationsBlocked,
            draft,
            delivery,
            update,
            onTarget: selected ? undefined : setTarget,
            onSend: () => void send(),
          }}
        >
          <PluginSlot name="renderer" />
          {!selected?.subagent && (
            <>
              <div className="mx-auto max-h-[35%] w-[calc(100%-2*var(--chat-gutter))] max-w-3xl shrink-0 space-y-2 overflow-y-auto overscroll-contain empty:hidden has-[[data-question-panel]]:max-h-[60%] has-[[data-question-panel]]:shrink has-[[data-secret-panel]]:max-h-[75%] has-[[data-secret-panel]]:shrink has-[[data-secret-panel]]:scroll-pb-16">
                <PluginSlot name="widgets" />
              </div>
              <SteerContext value={steer}>
                <PluginSlot name="composer" />
              </SteerContext>
            </>
          )}
        </DraftContext>
      </SurfaceContext>
    </ComposerContext>
  );
}

export default {
  id: "chats",
  slot: "editor.content",
  Component: Editor,
  contributions: { "editor.toolbar": Toolbar },
} satisfies Plugin;
