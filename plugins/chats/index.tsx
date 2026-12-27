import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  PluginSlot,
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
import { PencilLine, Plus } from "lucide-react";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import {
  activeChat,
  blankDraft,
  type ChatRow,
  ComposerContext,
  canSend,
  chats,
  type Delivery,
  type Draft,
  draftKey,
  submitDraft,
  targets,
} from "./model";
import { Composer, EmptyChat, History } from "./thread";

function Rename({ chat, close }: { chat: ChatRow; close: () => void }) {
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
  const title = chat?.item.title ?? t(selected ? "loading" : "newChat");
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-1"
      data-tauri-drag-region=""
    >
      <h1
        className="truncate text-[13px] font-medium"
        title={title}
        dir="auto"
        data-tauri-drag-region=""
      >
        {title}
      </h1>
      {chat && (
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
  const { t } = useTranslation("chats");
  const { selected, select } = useWorkbench();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [target, setTarget] = useState<string>();
  const list = useMemo(() => chats({ state, dispatch }), [state, dispatch]);
  const nodes = useMemo(() => targets({ state, dispatch }), [state, dispatch]);
  const chat = activeChat(list, selected);
  const nodeId = selected?.nodeId ?? target ?? nodes[0] ?? "";
  const online = selected ? !!chat?.online : nodes.includes(nodeId);
  const key = draftKey(selected);
  const draft = drafts[key] ?? blankDraft;
  const [recording, setRecording] = useState(false);
  const [delivery, setDelivery] = useState<Delivery>();
  const bind = useCallback((current: Delivery) => {
    setDelivery(current);
    return () =>
      setDelivery((previous) => (previous === current ? undefined : previous));
  }, []);
  const active = useRef(key);
  useLayoutEffect(() => {
    active.current = key;
  }, [key]);

  function update(value: Draft) {
    // Typing pins the chosen node. Losing a connection must never silently
    // redirect the first message of a new conversation to a different machine.
    if (!selected && nodeId) setTarget(nodeId);
    setDrafts((all) => ({ ...all, [key]: value }));
  }

  const insert = useCallback(
    (spoken: string) => {
      const phrase = spoken.trim();
      if (!phrase || active.current !== key) return;
      if (key === "new" && nodeId) setTarget(nodeId);
      setDrafts((all) => {
        const current = all[key] ?? blankDraft;
        if (current.status !== "idle" && current.status !== "failed")
          return all;
        const separator = !current.text || /\s$/.test(current.text) ? "" : " ";
        const text = current.text + separator + phrase;
        return { ...all, [key]: { text, status: "idle" } };
      });
    },
    [key, nodeId],
  );

  async function send() {
    if (recording) return;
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
        if (active.current === key) select(created);
      },
      delivery,
    );
    setDrafts((all) => ({ ...all, [destination]: result }));
  }

  return (
    <ComposerContext
      value={{
        nodeId,
        id: selected?.id,
        online,
        locked:
          draft.status === "sending" ||
          draft.status === "unknownCreate" ||
          draft.status === "unknownSend",
        insert,
        voiceBusy: setRecording,
        bind,
      }}
    >
      {chat ? (
        <History key={chat.key} chat={chat} dispatch={dispatch} />
      ) : selected ? (
        <div
          role="status"
          className="grid min-h-0 flex-1 place-content-center text-[13px] text-muted-foreground"
        >
          {t(state.nodes[nodeId]?.online ? "loading" : "offlineHistory")}
        </div>
      ) : (
        <EmptyChat />
      )}
      <div className="mx-auto max-h-[35%] w-full max-w-[48rem] shrink-0 overflow-y-auto px-4 empty:hidden">
        <PluginSlot name="widgets" />
      </div>
      <Composer
        nodeId={nodeId}
        nodes={nodes}
        online={online}
        recording={recording}
        mode={delivery?.mode}
        draft={draft}
        update={update}
        onTarget={selected ? undefined : setTarget}
        onSend={() => void send()}
      />
    </ComposerContext>
  );
}

export default {
  id: "chats",
  slot: "editor.content",
  Component: Editor,
  contributions: { "editor.toolbar": Toolbar },
} satisfies Plugin;
