import pencil from "@iconify-icons/ph/pencil-simple";
import { MessageJumpProvider } from "@inf.codes/ui/agents/message";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Input } from "@inf.codes/ui/components/input";
import {
  type Chat,
  type ComposerContext,
  defineView,
  errorMessage,
  Icon,
  type Selection,
  Slot,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { Fragment, useState } from "react";
import {
  AttachmentPreview,
  previewKey,
  type SentImages,
  SentPreviews,
} from "./attachments";
import { SyntaxTheme } from "./code";
import { Questions } from "./questions";
import { EmptyChat, Timeline } from "./timeline";

// Older hosts only have the floating jump button.
const JumpProvider = MessageJumpProvider ?? Fragment;

function Rename({ chat }: { chat: Chat }) {
  const { t: tr } = useI18n("ui");
  const { plugin } = useCore();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const [revision, setRevision] = useState(chat.revision);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        type="button"
        size="icon-sm"
        className="text-dim max-[721px]:size-9"
        title={tr("Rename chat")}
        aria-label={tr("Rename chat")}
        onClick={() => {
          setTitle(chat.title);
          setRevision(chat.revision);
          setError("");
          setOpen(true);
        }}
      >
        <Icon glyph={pencil} size={15} />
      </Button>
      <DialogContent showCloseButton={false} className="w-[min(360px,90vw)]">
        <form
          className="flex flex-wrap justify-end gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            try {
              await plugin("inf.conversation", "rename", {
                chatId: chat.id,
                title: title.trim(),
                expectedRevision: revision,
              });
              setOpen(false);
            } catch (reason) {
              setError(errorMessage(reason));
            } finally {
              setPending(false);
            }
          }}
        >
          <DialogTitle className="w-full">{tr("Rename chat")}</DialogTitle>
          <Input
            className="w-full rounded-[7px] border border-border p-2 max-[721px]:text-[16px]"
            id="chat-title"
            aria-label={tr("Rename chat")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          {error && (
            <p className="w-full text-danger" role="alert">
              {error}
            </p>
          )}
          <Button variant="ghost" type="button" onClick={() => setOpen(false)}>
            {tr("Cancel")}
          </Button>
          <Button type="submit" disabled={!title.trim() || pending}>
            {tr("Save")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Archived({ chat }: { chat: Chat }) {
  const { t: tr } = useI18n("ui");
  const { plugin } = useCore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function restore() {
    if (busy) return;
    setBusy(true);
    try {
      await plugin("inf.conversation", "update", {
        chatId: chat.id,
        expectedRevision: chat.revision,
        archived: false,
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      data-chat-restore=""
      className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-t px-3 py-1 text-center text-[13px] text-dim"
    >
      <p role="status">{tr("Archived chat. Restore it to continue.")}</p>
      <Button
        size="sm"
        variant="outline"
        aria-label={tr("Restore this chat")}
        disabled={busy}
        onClick={restore}
      >
        {tr("Restore")}
      </Button>
      {error && (
        <p role="alert" className="w-full wrap-anywhere text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function Conversation(context: Selection) {
  const { state } = useCore();
  const [images, setImages] = useState<SentImages>(() => new Map());
  const rememberPreviews: ComposerContext["rememberPreviews"] = (
    chatId,
    turnId,
    urls,
  ) => {
    if (!state) return;
    const key = previewKey(state.identity, chatId, turnId);
    const previews = urls
      .slice(0, 16)
      .map((url) =>
        url &&
        url.length <= 131072 &&
        /^data:image\/(png|jpeg|webp);base64,/.test(url)
          ? url
          : undefined,
      );
    if (!previews.some(Boolean)) return;
    setImages((previous) =>
      new Map([...previous].slice(-3)).set(key, previews),
    );
  };
  const composer = (
    <Slot
      name="chat.composer/v1"
      context={{ ...context, AttachmentPreview, rememberPreviews }}
    />
  );
  if (!context.chat)
    return context.draft ? (
      <>
        <EmptyChat />
        {composer}
      </>
    ) : null;
  const waiting = state?.turns.find(
    (t) => t.chatId === context.chat?.id && t.status === "waiting_for_input",
  );
  const rich = !!waiting?.questions?.length;
  return (
    <JumpProvider>
      <SyntaxTheme>
        <SentPreviews value={images}>
          <Timeline
            key={JSON.stringify([
              state?.identity.networkId,
              state?.identity.nodeId,
              context.chat.id,
            ])}
            chat={context.chat}
            openChat={context.openChat}
          />
        </SentPreviews>
      </SyntaxTheme>
      {context.chat.archived ? (
        <Archived key={context.chat.id} chat={context.chat} />
      ) : rich ? (
        <Slot name="chat.questions/v1" context={context} />
      ) : (
        composer
      )}
    </JumpProvider>
  );
}

export default defineView((ui) => {
  ui.slots.add("chat.questions/v1", Questions);
  ui.slots.add("workbench.main/v1", Conversation);
  ui.slots.add(
    "workbench.header.actions/v1",
    ({ chat }: Selection) =>
      chat && !chat.archived && <Rename key={chat.id} chat={chat} />,
  );
});
