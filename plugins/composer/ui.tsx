import enqueue from "@iconify-icons/ph/queue";
import { IconSwap } from "@inf.codes/ui/agents/icon-swap";

import { PromptActions } from "@inf.codes/ui/agents/prompt-actions";
import { ToolApproval } from "@inf.codes/ui/agents/tool-approval";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowUp,
  FileText,
  LoaderCircle,
  Paperclip,
  Plus,
  Send,
  Slash,
  Stop,
  X,
} from "@inf.codes/ui/components/icons";
import { Textarea } from "@inf.codes/ui/components/textarea";
import {
  type ComposerActions,
  type ComposerContext,
  defineView,
  errorMessage,
  Icon,
  Slot,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { type Draft, Drafts } from "./drafts";
import {
  type Attachment,
  caption,
  check,
  checkIncoming,
  droppedFiles,
  insertTextFile,
  lengthOf,
  prepareFiles,
  remainingBytes,
  renumber,
  resized,
  sentPreview,
} from "./files";
import { useFreehand } from "./freehand";
import { FreehandAccess } from "./freehand-access";
import {
  deleteInline,
  InlineFiles,
  insertInline,
  VoiceDraft,
} from "./inline-files";
import { mentionText, moveMentions } from "./mentions";
import { ModelButton } from "./model-button";
import { type Choice, codex, freehand, notes, usesAcp } from "./models";
import { Destination, Usage, useDevice } from "./options";
import { FullAccess, PermissionMenu } from "./permission-menu";
import {
  type Permission,
  permissionKey,
  useCodexPermission,
} from "./permissions";
import { Previews } from "./previews";
import { useProvider } from "./provider";
import { Queue } from "./queue";
import { type Trigger, trigger, useSuggestions } from "./suggestions";
import { needsUpload, uploadAttachments } from "./uploads";
import { control, useMentions } from "./use-mentions";

type Preference = {
  providerId: string;
  suggestedProviderId?: string;
  model?: string;
  revision: number;
};
type Props = {
  store: Drafts;
  draftKey: string;
  selection: ComposerContext;
  openWorktree: (workspaceId: string) => void;
  chatId: string;
  workspaceId: string;
  turn?: Turn;
  last?: Turn;
};
type Insertion = { chatId: string; text: string; attachments?: Attachment[] };

function unknownOutcome(reason: unknown) {
  return (
    (reason as { code?: string })?.code === "outcome_unknown" ||
    /outcome_unknown|outcome unknown|missing receipt|connection lost|timed? out/i.test(
      errorMessage(reason),
    )
  );
}

// Measure the entire composer stack, so the timeline keeps its last message
// and jump button clear of the actual editor height, including queue changes.
function measureComposer(element: HTMLDivElement | null) {
  const pane = element?.parentElement;
  if (!element || !pane) return;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const height = entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight;
    if (height > 0) pane.style.setProperty("--composer-height", `${height}px`);
  });
  observer.observe(element, { box: "border-box" });
  return () => {
    observer.disconnect();
    pane.style.removeProperty("--composer-height");
  };
}

function Editor({
  store,
  draftKey,
  selection,
  openWorktree,
  chatId,
  workspaceId,
  turn,
  last,
}: Props) {
  const { t: tr } = useI18n("ui");
  const { state, selected, call, plugin, query, error } = useCore();
  const fresh = !!selection.draft && !selection.chat;
  const mounted = useRef(false);
  const undo = useRef<
    { before: Draft; after: Draft; caret: number } | undefined
  >(undefined);
  const [actions, setActions] = useState<HTMLFieldSetElement | null>(null);
  const [composing, setComposing] = useState(false);
  const [automationHint, setAutomationHint] = useState(false);
  const [reading, setReading] = useState(false);
  const [upload, setUpload] = useState<number>();
  const uploading = useRef<AbortController | null>(null);
  const [voiceHost, setVoiceHost] = useState<HTMLDivElement | null>(null);
  const [capture, setCapture] = useState<"inline" | "overlay">();
  // Older voice views cover the form; embedded views share the attachment tray.
  const voiceBusy = useCallback((active: boolean, inline = false) => {
    setCapture(active ? (inline ? "inline" : "overlay") : undefined);
  }, []);
  const recording = !!capture;
  const dictating = capture === "inline";
  const [stopping, setStopping] = useState(false);
  const preparing = useRef(false);
  const imports = useRef<
    { source: File[] | string; replace?: Trigger; append: boolean }[]
  >([]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      uploading.current?.abort();
    };
  }, []);
  const running = turn?.status === "running";
  const [pending, setPending] = useState(false);
  const queueing = running || pending;
  const waiting = turn?.status === "waiting_for_input";
  const choices = waiting ? (turn.choices ?? []) : [];
  const approval =
    turn?.providerId === codex &&
    choices.length === 2 &&
    choices.includes("Decline") &&
    choices.includes("Allow once");
  const [provider, choose] = useState<Preference>();
  const [changing, setChanging] = useState(false);
  const [problem, setProblem] = useState("");
  const [reload, retry] = useState(0);
  const revision = running ? -1 : state?.cursor;

  useEffect(() => {
    if (changing || waiting || error) return;
    let active = true;
    async function read() {
      try {
        const value = await query<Preference>("plugin.call", {
          plugin: "inf.conversation",
          method: "getProvider",
          params: fresh ? {} : { chatId },
        });
        if (active) {
          choose(value);
          setProblem("");
        }
      } catch (reason) {
        if (active) setProblem(errorMessage(reason));
      }
    }
    void read();
    return () => {
      active = false;
    };
  }, [chatId, fresh, revision, changing, waiting, query, error, reload]);

  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const insert = useRef<HTMLInputElement>(null);
  const readDraft = () => store.get(draftKey);
  const draft = useSyncExternalStore(store.subscribe, readDraft, readDraft);
  const [hovering, hover] = useState(false);
  const [menu, setMenu] = useState(false);
  const [options, setOptions] = useState(false);
  const [current, suggest] = useState<Trigger>();
  const [queueRevision, refreshQueue] = useState(0);
  const suggestion = provider?.suggestedProviderId;
  const mode = useFreehand(draftKey, fresh, turn?.providerId);
  const baseProvider =
    draft.selectedProvider ??
    (!last || last.providerId === suggestion || last.providerId === freehand
      ? suggestion
      : undefined) ??
    provider?.providerId ??
    "";
  const providerId =
    turn?.providerId ?? (mode.active ? freehand : baseProvider);
  const isFreehand = providerId === freehand;
  const device = useDevice();
  const savedModel =
    providerId === provider?.providerId ? provider.model : undefined;
  const freehandTurn =
    turn ?? (last?.providerId === freehand ? last : undefined);
  const catalog = useProvider(
    providerId,
    isFreehand
      ? (mode.choice ?? {
          model: freehandTurn?.model ?? undefined,
          effort: freehandTurn?.effort ?? undefined,
        })
      : !draft.model && savedModel
        ? { ...draft, model: savedModel }
        : draft,
    last,
    revision,
  );
  const { providers } = catalog;
  const available = catalog.available;
  const [unconfirmedStop, setUnconfirmedStop] = useState<string>();
  const isCodex = available && providerId === codex && !waiting;
  const permissionScope = isCodex
    ? permissionKey(state?.identity, selected)
    : undefined;
  const editable = !!permissionScope && !error && !problem;
  const access = useCodexPermission(permissionScope, editable);
  const [confirm, review] = useState(false);
  useLayoutEffect(() => review(false), [editable, access.value]);
  const isAcp = available && usesAcp(providerId);
  const length = lengthOf(draft.text);
  const readOnly = !!(
    draft.busy ||
    draft.uncertain ||
    changing ||
    (turn && unconfirmedStop === turn.id)
  );
  const locked = readOnly || recording;
  const routing = useMentions(waiting ? "" : draft.text, draft.mentions);
  const inline = !!(draft.attachments.length || routing.mentions.length);
  const attachmentsLocked = readOnly || waiting || capture === "overlay";
  const canSend =
    !reading &&
    !locked &&
    !error &&
    available &&
    (!isFreehand || mode.active) &&
    (waiting || !problem) &&
    (!isCodex || editable);
  const enabled =
    canSend &&
    !routing.pending &&
    (!!draft.text.trim() || !!draft.attachments.length) &&
    length <= 4096;
  const usage =
    last?.providerId === providerId &&
    (!catalog.choice.model || last.model === catalog.choice.model)
      ? last.usage
      : undefined;

  function patch(changes: Partial<Draft>) {
    store.set(draftKey, { ...store.get(draftKey), ...changes });
  }
  function edit(changes: Partial<Draft>) {
    undo.current = undefined;
    const before = store.get(draftKey);
    if (
      changes.text !== undefined &&
      before.mentions &&
      !("mentions" in changes)
    )
      changes.mentions = moveMentions(
        before.text,
        changes.text,
        before.mentions,
      );
    patch({ error: undefined, operation: undefined, ...changes });
  }
  function setPermission(next: Permission) {
    if (locked || !editable || !mounted.current) return;
    if (access.save(next)) edit({});
    else
      patch({
        error:
          "Could not save agent permissions. Check the current setting before sending.",
      });
  }
  function close() {
    setMenu(false);
    suggest(undefined);
  }
  function focus(at?: number) {
    const text = store.get(draftKey).text;
    requestAnimationFrame(() => {
      const field = input.current;
      // Selecting text for replacement can precede the next input event.
      // Don't collapse that selection while the draft still looks unchanged.
      if (
        !field ||
        store.get(draftKey).text !== text ||
        field.selectionStart !== field.selectionEnd
      )
        return;
      field.focus({ preventScroll: true });
      if (at !== undefined) field.setSelectionRange(at, at);
    });
  }

  function removeInline(backward: boolean) {
    const field = input.current;
    if (
      !field ||
      field.readOnly ||
      locked ||
      waiting ||
      !inline ||
      store.get(draftKey) !== draft
    )
      return false;
    const prior = field.selectionStart;
    const next = deleteInline(
      draft.text,
      draft.attachments,
      prior,
      field.selectionEnd,
      backward ? "backward" : "forward",
      routing.mentions.filter(
        (m) =>
          current?.offset !== m.start ||
          draft.mentions?.some((choice) => choice.start === m.start),
      ),
    );
    if (!next) return false;
    edit({ text: next.text, attachments: next.attachments });
    undo.current = { before: draft, after: store.get(draftKey), caret: prior };
    close();
    field.setSelectionRange(next.caret, next.caret);
    focus(next.caret);
    return true;
  }
  const nativeDelete = useEffectEvent((event: InputEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !event.cancelable ||
      composing
    )
      return;
    if (
      (event.inputType === "deleteContentBackward" ||
        event.inputType === "deleteContentForward") &&
      removeInline(event.inputType === "deleteContentBackward")
    )
      event.preventDefault();
  });
  useEffect(() => {
    const field = input.current;
    if (!field || !inline) return;
    const beforeInput = (event: Event) => nativeDelete(event as InputEvent);
    field.addEventListener("beforeinput", beforeInput);
    return () => field.removeEventListener("beforeinput", beforeInput);
  }, [inline]);

  const steerEligible =
    running &&
    turn.canSteer === true &&
    isCodex &&
    !inline &&
    !routing.problem &&
    !!draft.text.trim() &&
    !/(?:^|\s)\$[\p{L}_]/u.test(draft.text);
  async function send(answer?: string, steer = false) {
    const live = store.get(draftKey);
    if (
      !canSend ||
      preparing.current ||
      (!answer && !enabled) ||
      live.busy ||
      (isFreehand && !mode.current()) ||
      (isCodex && !access.current()) ||
      (steer && !steerEligible)
    )
      return;
    if (!waiting && routing.problem) {
      close();
      patch({ error: routing.problem });
      return;
    }
    if (
      routing.steps.length &&
      (draft.promptMode === "plan" || isFreehand || providerId === notes)
    ) {
      patch({
        error: tr("Choose a standard agent outside plan mode to delegate."),
      });
      return;
    }
    const attachments = draft.attachments;
    const text =
      answer ??
      (draft.text.trim()
        ? draft.text
        : attachments.map((item, n) => caption(item, n + 1)).join(" "));
    const unique = () =>
      crypto.randomUUID?.() ??
      crypto.getRandomValues(new Uint32Array(4)).join("-");
    const method = steer ? "steer" : queueing ? "queue" : "send";
    const previous = draft.operation;
    const operation: NonNullable<Draft["operation"]> =
      previous?.provider === providerId &&
      (previous.method === "steer") === steer &&
      (!steer || previous.turnId === turn?.id)
        ? previous
        : { id: unique(), provider: providerId, method, turnId: turn?.id };
    close();
    let destination = fresh ? draft.createdChatId : chatId;
    const creationId = fresh ? (draft.creationId ?? operation.id) : undefined;
    let staging = false;
    let phase: NonNullable<Draft["uncertain"]> = !destination
      ? "creation"
      : waiting
        ? "reply"
        : steer
          ? "steer"
          : "send";
    patch({
      busy: true,
      operation,
      creationId,
      error: undefined,
      inFlight: phase,
    });
    try {
      check(attachments, text);
      if (!destination) {
        if (!selection.createChat || !creationId)
          throw Error("Choose a workspace for this chat.");
        const created = await selection.createChat(creationId);
        if (!created?.id) throw Error("outcome_unknown");
        destination = created.id;
        patch({ createdChatId: destination, inFlight: "send" });
        if (!mounted.current)
          throw Error("Chat created. Return to this draft to send.");
        // A new draft has no saved provider yet. Preserve its explicit choice
        // for when the user turns Freehand off, without persisting the grant.
        if (isFreehand && draft.selectedProvider) {
          await plugin("inf.conversation", "setProvider", {
            chatId: destination,
            providerId: draft.selectedProvider,
            expectedRevision: 0,
          });
        }
        if ((isCodex && !access.current()) || (isFreehand && !mode.current()))
          throw Error("Permissions changed. Check this draft before sending.");
        phase = "send";
      }
      if (waiting) {
        const result = await call<{ id: string }>("turns.respond", {
          turnId: turn.id,
          interactionId: turn.interactionId,
          answer: text,
        });
        if (result?.id !== turn.id) throw Error("outcome_unknown");
      } else if (steer && turn) {
        const result = await plugin<{ id: string; accepted: boolean }>(
          "inf.conversation",
          "steer",
          { turnId: turn.id, text, operationId: operation.id },
        );
        if (!result?.id || result.accepted !== true)
          throw Error("outcome_unknown");
      } else {
        let files:
          | typeof attachments
          | Awaited<ReturnType<typeof uploadAttachments>> = attachments;
        if (needsUpload(attachments)) {
          staging = true;
          const controller = new AbortController();
          uploading.current = controller;
          files = await uploadAttachments(
            query,
            destination,
            operation.id,
            attachments,
            setUpload,
            controller.signal,
          );
          uploading.current = null;
          setUpload(undefined);
          if (
            !mounted.current ||
            store.get(draftKey).operation?.id !== operation.id
          )
            throw Error("Return to this draft to finish sending.");
          if ((isCodex && !access.current()) || (isFreehand && !mode.current()))
            throw Error(
              "Permissions changed. Check this draft before sending.",
            );
          staging = false;
        }
        let contextRef: { plugin: string; id: string } | undefined;
        if (routing.steps.length) {
          staging = true;
          const prepared = await query<{ id: string }>("plugin.call", {
            plugin: control,
            method: "prepare",
            params: {
              chatId: destination,
              providerId,
              operationId: operation.id,
              text,
              steps: routing.steps,
            },
          });
          if (
            !prepared?.id ||
            !mounted.current ||
            store.get(draftKey).operation?.id !== operation.id
          )
            throw Error("Return to this draft to finish sending.");
          if (isCodex && !access.current())
            throw Error(
              "Permissions changed. Check this draft before sending.",
            );
          contextRef = { plugin: control, id: prepared.id };
          staging = false;
        }
        const result = await plugin<{ id: string; chatId?: string }>(
          "inf.conversation",
          operation.method,
          {
            chatId: destination,
            providerId,
            text,
            operationId: operation.id,
            ...(contextRef && { contextRef }),
            ...(files.length ? { attachments: files } : {}),
            ...(isCodex || isAcp
              ? {
                  model: draft.model ?? savedModel,
                  effort: draft.effort,
                  serviceTier: draft.serviceTier,
                  promptMode: draft.promptMode,
                }
              : {}),
            ...(isAcp ? { sessionOptions: draft.sessionOptions } : {}),
            ...(isFreehand
              ? {
                  permission: "full",
                  model: mode.choice?.model,
                  effort: mode.choice?.effort,
                }
              : {}),
            ...(isCodex ? { permission: access.value } : {}),
          },
        );
        if (!result?.id || (result.chatId && result.chatId !== destination))
          throw Error("outcome_unknown");
        if (files !== attachments && selection.rememberPreviews) {
          // A thumbnail is optional. It must never turn a confirmed send
          // into a failed draft that the user might accidentally send twice.
          try {
            selection.rememberPreviews(
              destination,
              result.id,
              attachments.map(sentPreview),
            );
          } catch {
            /* Older chat views can show the file names. */
          }
        }
        refreshQueue((n) => n + 1);
      }
      // Never clear a newer draft if the receipt arrived after navigation.
      if (store.get(draftKey).operation?.id !== operation.id) return;
      const next: Draft = {
        text: "",
        attachments: [],
        model: draft.model,
        modelName: draft.modelName,
        effort: draft.effort,
        serviceTier: draft.serviceTier,
        promptMode: draft.promptMode,
        sessionOptions: draft.sessionOptions,
      };
      if (fresh) {
        const key = keyFor(state?.identity.nodeId, destination);
        if (isFreehand) mode.transfer(key);
        const existing = store.get(key);
        if (
          !existing.text &&
          !existing.attachments.length &&
          !existing.busy &&
          !existing.operation &&
          !existing.selectedProvider &&
          !existing.model
        )
          store.set(key, next);
        store.set(draftKey, { text: "", attachments: [] });
        if (mounted.current) selection.openChat(destination);
      } else store.set(draftKey, next);
    } catch (reason) {
      if (store.get(draftKey).operation?.id !== operation.id) return;
      setUpload(undefined);
      const cancelled = uploading.current?.signal.aborted;
      uploading.current = null;
      const message = cancelled ? undefined : errorMessage(reason);
      // Losing a chunk acknowledgement never dispatches a provider request.
      const unknown = !staging && unknownOutcome(reason);
      patch({
        busy: false,
        inFlight: undefined,
        error: unknown ? undefined : message,
        uncertain: unknown ? phase : undefined,
      });
    }
  }

  async function cancel() {
    if (!turn || locked || unconfirmedStop === turn.id) return;
    setStopping(true);
    patch({ busy: true, error: undefined });
    try {
      const result = await call<Turn>("turns.cancel", { turnId: turn.id });
      if (
        result?.id !== turn.id ||
        !["cancelled", "interrupted", "completed", "failed"].includes(
          result.status,
        )
      )
        throw Error("outcome_unknown");
    } catch (reason) {
      if (unknownOutcome(reason)) setUnconfirmedStop(turn.id);
      else patch({ error: errorMessage(reason) });
    } finally {
      patch({ busy: false });
      setStopping(false);
    }
  }

  async function setProvider(id: string, next?: Choice) {
    if (
      !provider ||
      !providers.some((p) => p.id === id) ||
      locked ||
      (turn && id !== providerId)
    )
      return;
    if (id === freehand) {
      if (!next || reading || error || problem || (pending && !mode.active))
        return;
      mode.select(next);
      if (mode.active) edit({});
      return;
    }
    const options = {
      model: next?.model,
      modelName: next?.modelName,
      effort: next?.effort,
      promptMode: next?.promptMode,
      serviceTier: next?.serviceTier,
      sessionOptions: next?.sessionOptions,
    };
    if (selection.draft) {
      if (mode.active) mode.leave();
      edit({ ...options, selectedProvider: id });
      return;
    }
    if (id === baseProvider && id !== suggestion) {
      if (mode.active) mode.leave();
      edit(options);
      return;
    }
    setChanging(true);
    try {
      const saved = await plugin<{ revision: number }>(
        "inf.conversation",
        "setProvider",
        {
          chatId,
          providerId: id,
          expectedRevision: provider.revision,
        },
      );
      choose({ providerId: id, revision: saved.revision });
      if (mode.active) mode.leave();
      edit(options);
    } catch (reason) {
      patch({ error: errorMessage(reason) });
    } finally {
      setChanging(false);
    }
  }

  async function attach(source: File[] | string, replace?: Trigger) {
    if (attachmentsLocked || store.get(draftKey).busy) return;
    imports.current.push({ source, replace, append: dictating });
    if (preparing.current) return;
    close();
    preparing.current = true;
    setReading(true);
    patch({ error: undefined });
    try {
      while (imports.current.length && mounted.current) {
        const batch = imports.current.shift();
        if (!batch) break;
        const { source, replace, append } = batch;
        try {
          let files: File[];
          if (typeof source === "string") {
            const { content } = await query<{ content: string }>(
              "plugin.call",
              {
                plugin: "inf.files",
                method: "read",
                params: { workspaceId, path: source },
              },
            );
            files = [
              new File([content], source.split("/").at(-1) ?? source, {
                type: "text/plain",
              }),
            ];
          } else files = source;
          if (!mounted.current) return;
          const added = await prepareFiles(
            files,
            store.get(draftKey).attachments,
          );
          const live = store.get(draftKey);
          if (!mounted.current || live.busy || live.uncertain) return;
          // Compression can finish after typing. Apply it at the live
          // selection, and never replace a mention that the user changed.
          // A selection in the hidden editor must never be replaced by a file
          // picked during dictation, even if the transcript finished first.
          const start = append
            ? live.text.length
            : (replace?.offset ??
              input.current?.selectionStart ??
              live.text.length);
          const end = append
            ? start
            : replace
              ? start + replace.token.length
              : (input.current?.selectionEnd ?? start);
          if (replace && live.text.slice(start, end) !== replace.token)
            throw Error("The file mention changed. Choose the file again.");
          const next = insertInline(live, start, end, added);
          check(next.attachments, next.text);
          edit({
            text: next.text,
            attachments: next.attachments,
            error: live.error,
          });
          close();
          if (!append) focus(next.caret);
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        } catch (reason) {
          if (mounted.current) patch({ error: errorMessage(reason) });
        }
      }
    } finally {
      preparing.current = false;
      if (mounted.current) setReading(false);
    }
  }

  async function insertText(file: File) {
    if (locked || preparing.current) return;
    patch({ busy: true, error: undefined });
    try {
      if (file.size > 4096 * 4) throw Error();
      const body = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      const text = insertTextFile(draft.text, file.name, body);
      if (!text) throw Error();
      edit({ busy: false, text });
      focus(text.length);
    } catch {
      patch({
        busy: false,
        error:
          "Insert a non-empty UTF-8 file within the 4,096-character message limit.",
      });
    }
  }

  const receive = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent<Insertion>).detail;
    if (
      attachmentsLocked ||
      (dictating && !detail?.attachments?.length) ||
      preparing.current ||
      detail?.chatId !== chatId ||
      typeof detail.text !== "string"
    )
      return;
    try {
      const added = detail.attachments ?? [];
      checkIncoming(added);
      const attachments = [...draft.attachments, ...added];
      const incoming = added.length
        ? renumber(detail.text, draft.attachments.length)
        : detail.text;
      const text = [draft.text, incoming].filter(Boolean).join("\n\n");
      check(attachments, text);
      edit({ text, attachments });
      close();
      if (!dictating) focus(text.length);
      event.preventDefault();
    } catch (reason) {
      patch({ error: errorMessage(reason) });
    }
  });
  const drop = useEffectEvent((files: File[]) => {
    if (files.length) void attach(files);
  });
  const budget = useEffectEvent((event: Event) => {
    const detail = (event as CustomEvent<{ chatId: string; remaining: number }>)
      .detail;
    if (detail?.chatId === chatId)
      detail.remaining =
        attachmentsLocked || preparing.current
          ? 0
          : remainingBytes(draft.attachments);
  });
  useEffect(() => {
    function compose(event: Event) {
      receive(event);
    }
    function checkBudget(event: Event) {
      budget(event);
    }
    function onPaste(event: ClipboardEvent) {
      if (
        event.defaultPrevented ||
        waiting ||
        !form.current?.getClientRects().length ||
        document.querySelector('[role="dialog"]') ||
        (event.target instanceof Element &&
          event.target.closest(
            "input,textarea,[contenteditable=true],[role=textbox]",
          ))
      )
        return;
      const files = droppedFiles(event.clipboardData);
      if (files.length) {
        event.preventDefault();
        drop(files);
      }
    }
    function onDrag(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.type === "drop") {
        hover(false);
        if (
          !document.querySelector('[role="dialog"]') &&
          form.current?.getClientRects().length
        )
          drop(droppedFiles(event.dataTransfer));
      } else if (!waiting) hover(true);
    }
    function clear(event: DragEvent) {
      if (!event.relatedTarget) hover(false);
    }
    function focusAutomation() {
      const field = input.current;
      if (waiting || !field?.getClientRects().length) return;
      field.focus({ preventScroll: true });
      setAutomationHint(!field.value);
    }
    window.addEventListener("inf:ask-automation", focusAutomation);
    window.addEventListener("inf:compose", compose);
    window.addEventListener("inf:compose-budget", checkBudget);
    window.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onDrag);
    window.addEventListener("dragleave", clear);
    window.addEventListener("drop", onDrag);
    return () => {
      window.removeEventListener("inf:ask-automation", focusAutomation);
      window.removeEventListener("inf:compose", compose);
      window.removeEventListener("inf:compose-budget", checkBudget);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onDrag);
      window.removeEventListener("dragleave", clear);
      window.removeEventListener("drop", onDrag);
    };
  }, [waiting]);
  useEffect(() => {
    if (!current) return;
    const outside = (event: PointerEvent) => {
      if (!form.current?.contains(event.target as Node)) {
        suggest(undefined);
      }
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [current]);

  function addAction(key: string) {
    if (locked) return;
    if (key === "attach") picker.current?.click();
    else if (key === "insert") insert.current?.click();
    else if (key === "commands") {
      const start = input.current?.selectionStart ?? draft.text.length;
      const end = input.current?.selectionEnd ?? start;
      const removed =
        start === end
          ? undefined
          : deleteInline(draft.text, draft.attachments, start, end, "forward");
      const before = removed
        ? removed.text.slice(0, removed.caret)
        : draft.text.slice(0, start);
      const after = removed
        ? removed.text.slice(removed.caret)
        : draft.text.slice(end);
      const prefix = before.replace(/(^|\s)\/[\p{L}\p{N}_.:-]*$/u, "$1");
      const slash = /\S$/.test(prefix) ? " /" : "/";
      const caret = prefix.length + slash.length;
      edit({
        text: prefix + slash + after,
        attachments: removed?.attachments ?? draft.attachments,
      });
      suggest({ offset: caret - 1, token: "/" });
      focus(caret);
    }
  }

  const suggestions = useSuggestions({
    targets: routing.targets,
    acpCommands: catalog.commands,
    workspaceId,
    current,
    codex: isCodex && !error,
    compact:
      !turn &&
      last?.providerId === codex &&
      last.initiator !== "fork" &&
      !draft.attachments.length &&
      current?.token === draft.text,
    acpProvider: isAcp && !error ? providerId : undefined,
    plan: isCodex && (!!draft.promptMode || (catalog.selected?.plan ?? true)),
    planned: !!draft.promptMode,
    close,
    select: ({ file, action, skill, command, target }) => {
      if (locked) return;
      if (target && current) {
        const { offset, token } = current;
        if (draft.text.slice(offset, offset + token.length) !== token) return;
        const handle = mentionText(target, token.slice(1));
        const computer = target.kind === "agent" && target.computer;
        const suffix = draft.text.slice(offset + token.length);
        const device =
          computer &&
          !routing.mentions.some(
            (m) =>
              m.target.kind === "computer" &&
              m.target.id === computer.id &&
              (m.start >= offset ||
                !routing.mentions.some(
                  (item) => item.target.kind === "agent" && item.start < offset,
                )),
          )
            ? mentionText(computer, "")
            : "";
        const inserted =
          handle +
          (device ? " " + device : "") +
          (/^[\s.,!?]/.test(suffix) ? "" : " ");
        const text = draft.text.slice(0, offset) + inserted + suffix;
        const end = offset + handle.length;
        const mentions = moveMentions(draft.text, text, draft.mentions).filter(
          (m) => m.start !== offset,
        );
        mentions.push({ start: offset, end, target });
        if (computer && device)
          mentions.push({
            start: end + 1,
            end: end + 1 + device.length,
            target: computer,
          });
        edit({ text, mentions });
        undo.current = {
          before: draft,
          after: store.get(draftKey),
          caret: offset + token.length,
        };
        close();
        focus(offset + inserted.length);
        return;
      }
      if (file?.kind === "file") {
        void attach(file.path, current);
        return;
      }
      const token = command
        ? `/${command} `
        : file
          ? `@${file.path}/`
          : skill
            ? `$${skill.name} `
            : action === "mention"
              ? "@"
              : action === "skill"
                ? "$"
                : "";
      const from =
        current?.offset ?? input.current?.selectionStart ?? draft.text.length;
      const to = current
        ? from + current.token.length
        : (input.current?.selectionEnd ?? from);
      const text = draft.text.slice(0, from) + token + draft.text.slice(to);
      if (text !== draft.text) edit({ text });
      close();
      if (token) {
        if (!skill && !command) suggest({ offset: from, token });
        focus(from + token.length);
      }
      if (action === "insert") insert.current?.click();
      if (action === "attach") picker.current?.click();
      if (action === "model") setOptions(true);
      if (action === "providers") catalog.manage();
      if (action === "plan") {
        if (draft.promptMode) edit({ promptMode: undefined });
        else {
          patch({ busy: true });
          catalog.load(catalog.node, providerId, false).then(
            (models) => {
              const model = models.find((m) =>
                draft.model ? m.id === draft.model : m.default,
              );
              if (model?.plan) edit({ promptMode: "plan", busy: false });
              else
                patch({
                  busy: false,
                  error: "Plan mode is unavailable for this model.",
                });
            },
            (reason) => patch({ busy: false, error: errorMessage(reason) }),
          );
        }
        focus(from);
      }
    },
  });
  const messageError =
    draft.error ||
    problem ||
    (isCodex &&
      !permissionScope &&
      tr("Cannot identify the target computer.")) ||
    ((waiting || provider) && !available
      ? turn
        ? tr("Provider unavailable on this computer.")
        : tr("Provider unavailable. Choose a different provider.")
      : "");
  const renderAction: ComposerActions["renderAction"] = (content) =>
    actions && createPortal(content, actions);
  const bar = selection.statusBar;
  const meter = usage && <Usage {...usage} inline={!!bar} />;
  return (
    <div
      ref={fresh ? undefined : measureComposer}
      data-chat-composer=""
      data-new-chat={fresh ? "" : undefined}
      className="pointer-events-none relative flex min-h-0 max-h-[calc(100%-5rem)] shrink-0 flex-col px-[var(--chat-gutter,0.75rem)] pb-1 text-(length:--text-ui) sm:pb-2"
    >
      <div
        data-chat-widgets=""
        className="pointer-events-auto relative mx-auto max-h-[35cqh] w-full max-w-3xl space-y-2 overflow-y-auto overscroll-contain empty:hidden"
      >
        <Slot
          name="chat.widgets/v1"
          context={{
            chat: selection.chat,
            turn,
            renderAction,
            rightPanel: selection.rightPanel,
          }}
        />
        <Slot
          name="composer.context/v1"
          context={{
            ...selection,
            renderAction,
            insertText(text: string) {
              if (locked || waiting || !text || !input.current) return false;
              const current = store.get(draftKey);
              const next = current.text ? current.text + "\n" + text : text;
              if (lengthOf(next) > 4096 || current.busy || current.uncertain)
                return false;
              edit({ text: next });
              focus(next.length);
              return true;
            },
          }}
        />
        {!fresh && (
          <Queue
            chatId={chatId}
            onPending={setPending}
            running={!!turn}
            revision={turn ? queueRevision : (state?.cursor ?? 0)}
            paused={
              !!last &&
              ["failed", "cancelled", "interrupted"].includes(last.status)
            }
          />
        )}
        <fieldset
          data-composer-actions=""
          ref={setActions}
          aria-label={tr("Chat actions")}
        />
      </div>
      <div
        data-chat-field=""
        className="@container/editor relative mx-auto mt-2 w-full max-w-3xl flex-none"
      >
        <form
          ref={form}
          aria-label={tr("Message composer")}
          className="pointer-events-auto relative min-w-0 rounded-2xl border border-border bg-card p-2 transition-[border-color] duration-150 ease-out motion-reduce:transition-none"
          onSubmit={(event) => {
            event.preventDefault();
            input.current?.focus();
            void send();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        >
          <div
            data-prompt-body=""
            inert={capture === "overlay"}
            className="min-w-0 inert:invisible"
          >
            {!recording && suggestions.list}
            <span className="sr-only" aria-live="polite" aria-atomic="true">
              {routing.pending
                ? routing.problem
                : routing.steps.length > 0 &&
                  tr("Selected agents in order · {agents}", {
                    agents: routing.steps
                      .map((step) =>
                        [step.mention, step.device?.mention]
                          .filter(Boolean)
                          .join(" "),
                      )
                      .join(", "),
                  })}
            </span>
            {turn && unconfirmedStop === turn.id && (
              <div
                role="alert"
                className="mb-2 flex flex-wrap items-center gap-2 px-2 text-[13px]"
              >
                <span>
                  {tr(
                    "Stop not confirmed. Check the active turn before trying again.",
                  )}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!error}
                  onClick={() => setUnconfirmedStop(undefined)}
                >
                  {tr("I checked")}
                </Button>
              </div>
            )}
            {draft.uncertain && (
              <div
                role="alert"
                className="mb-2 flex flex-wrap items-center gap-2 px-2 text-[13px]"
              >
                <span>
                  {draft.uncertain === "creation"
                    ? tr(
                        "Delivery not confirmed. Check your chat list before trying again.",
                      )
                    : tr(
                        "Delivery not confirmed. Check the chat and queue before trying again.",
                      )}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!error}
                  onClick={() => patch({ uncertain: undefined })}
                >
                  {tr("I checked")}
                </Button>
              </div>
            )}
            {messageError && (
              <p
                role="alert"
                className="mb-2 px-2 text-[13px] text-danger wrap-anywhere"
              >
                {tr(messageError)}
                {problem && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => retry((n) => n + 1)}
                  >
                    {tr("Retry")}
                  </Button>
                )}
              </p>
            )}
            {approval ? (
              <div
                inert={!canSend}
                data-slot="composer-approval"
                className="max-h-[34dvh] overflow-y-auto wrap-anywhere"
              >
                <ToolApproval
                  tool="Codex"
                  title={tr("Allow this action?")}
                  description={turn?.question}
                  labels={{ deny: "Decline" }}
                  status={draft.busy ? "approving" : "pending"}
                  className="max-h-[34dvh] overflow-y-auto wrap-anywhere"
                  onApprove={() => void send("Allow once")}
                  onDeny={() => void send("Decline")}
                />
              </div>
            ) : (
              choices.length > 0 && (
                <div className="flex flex-wrap gap-2 px-2 pb-2">
                  {choices.map((answer) => (
                    <Button
                      variant="outline"
                      type="button"
                      key={answer}
                      className="h-auto min-h-8 max-w-full py-1.5 whitespace-normal wrap-anywhere"
                      disabled={!canSend}
                      onClick={() => send(answer)}
                    >
                      {answer}
                    </Button>
                  ))}
                </div>
              )
            )}
            {hovering && (
              <div
                role="status"
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] border border-dashed border-foreground/40 bg-background/95 text-(length:--text-ui)"
              >
                <Paperclip aria-hidden className="size-4" />
                {tr("Drop to attach files")}
              </div>
            )}
            <Previews
              chatId={chatId}
              AttachmentPreview={selection.AttachmentPreview}
              files={draft.attachments}
              busy={attachmentsLocked || reading}
              remove={(index) => {
                const at = input.current?.selectionStart ?? draft.text.length;
                const text = renumber(draft.text, -1, index + 1).trimEnd();
                const caret = renumber(
                  draft.text.slice(0, at),
                  -1,
                  index + 1,
                ).length;
                edit({
                  text,
                  attachments: draft.attachments.filter((_, n) => n !== index),
                });
                if (!dictating) focus(Math.min(caret, text.length));
              }}
            />
            {upload !== undefined ? (
              <div
                role="status"
                className="flex items-center gap-2 px-2 py-1 text-xs tabular-nums text-muted-foreground"
              >
                <span>{tr("Uploading attachments")}</span>
                <span className="h-1 min-w-4 flex-1 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-foreground/60"
                    style={{ width: upload + "%" }}
                  />
                </span>
                <span>{upload}%</span>
                <Button
                  type="button"
                  aria-label={tr("Cancel upload")}
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0 rounded-full"
                  onClick={() => uploading.current?.abort()}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ) : reading ? (
              <p
                role="status"
                className="inline-flex items-center gap-1 px-2 text-xs text-muted-foreground"
              >
                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                {tr("Preparing attachments…")}
              </p>
            ) : (
              draft.attachments.some(resized) && (
                <p className="px-2 text-xs text-muted-foreground">
                  {tr("Large images were compressed for sending.")}
                </p>
              )
            )}
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label={tr("Choose attachments")}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (files.length) void attach(files);
              }}
            />
            <input
              ref={insert}
              type="file"
              hidden
              aria-label={tr("Choose text file")}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void insertText(file);
              }}
            />
            <div ref={setVoiceHost} hidden={!dictating} />
            {!choices.length && (
              <div className="relative min-w-0" hidden={dictating}>
                <div
                  aria-hidden
                  data-prompt-mirror=""
                  className="pointer-events-none invisible overflow-hidden px-2 py-1.5 text-(length:--text-message) leading-6 whitespace-pre-wrap [overflow-wrap:break-word] pointer-coarse:text-base"
                  style={{
                    minHeight:
                      "min(28dvh,var(--prompt-max-height,100dvh),2.25rem)",
                    maxHeight:
                      "min(28dvh,var(--prompt-max-height,100dvh),9.75rem)",
                  }}
                >
                  {draft.text}
                  {"\u200b"}
                </div>
                <Textarea
                  ref={input}
                  rows={1}
                  aria-label={waiting ? tr("Reply") : tr("Message")}
                  aria-invalid={length > 4096}
                  aria-busy={routing.pending || undefined}
                  aria-autocomplete={waiting ? undefined : "list"}
                  aria-controls={
                    suggestions.active ? "composer-suggestions" : undefined
                  }
                  aria-activedescendant={suggestions.selectedId}
                  className="absolute inset-0 block h-full min-h-0 w-full resize-none overflow-y-auto overscroll-contain rounded-none border-0 bg-transparent px-2 py-1.5 text-(length:--text-message) leading-6 text-foreground outline-none placeholder:text-muted-foreground placeholder:opacity-100 focus-visible:ring-0 [scrollbar-width:none] pointer-coarse:text-base md:text-(length:--text-message)"
                  placeholder={
                    waiting
                      ? tr("Type your reply…")
                      : automationHint
                        ? tr("Describe the task and when to run it…")
                        : queueing
                          ? tr("Queue a follow-up…")
                          : fresh
                            ? tr("Start a new chat…")
                            : tr("Ask anything, @ or /")
                  }
                  value={draft.text}
                  readOnly={
                    locked || (!turn && !provider && !problem && !error)
                  }
                  onCompositionStart={() => {
                    setComposing(true);
                    close();
                  }}
                  onCompositionEnd={() => setComposing(false)}
                  onChange={(event) => {
                    if (automationHint) setAutomationHint(false);
                    const { value, selectionStart } = event.target;
                    edit({ text: value });
                    setMenu(false);
                    if (
                      !waiting &&
                      !composing &&
                      !(event.nativeEvent as InputEvent).isComposing
                    )
                      suggest(trigger(value, selectionStart));
                  }}
                  onBlur={() => setAutomationHint(false)}
                  onClick={close}
                  onPaste={(event) => {
                    const files = droppedFiles(event.clipboardData);
                    if (files.length && !waiting) {
                      event.preventDefault();
                      void attach(files);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (
                      composing ||
                      event.nativeEvent.isComposing ||
                      event.nativeEvent.keyCode === 229 ||
                      event.defaultPrevented
                    )
                      return;
                    if (
                      (event.ctrlKey || event.metaKey) &&
                      !event.shiftKey &&
                      !event.altKey &&
                      !event.repeat &&
                      event.key.toLowerCase() === "z" &&
                      undo.current?.after === draft
                    ) {
                      const { before, caret } = undo.current;
                      event.preventDefault();
                      edit({
                        text: before.text,
                        attachments: before.attachments,
                        mentions: before.mentions,
                      });
                      focus(caret);
                      return;
                    }
                    if (
                      (event.key === "Backspace" || event.key === "Delete") &&
                      !event.ctrlKey &&
                      !event.altKey &&
                      !event.metaKey &&
                      removeInline(event.key === "Backspace")
                    ) {
                      event.preventDefault();
                      return;
                    }
                    if (suggestions.keydown(event)) {
                      event.preventDefault();
                      event.stopPropagation();
                      return;
                    }
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      (!matchMedia("(pointer:coarse)").matches ||
                        event.ctrlKey ||
                        event.metaKey)
                    ) {
                      event.preventDefault();
                      if (!event.repeat) void send();
                    }
                  }}
                />
                <Slot
                  name="composer.suggestion/v1"
                  context={{
                    chatId,
                    last,
                    providerId,
                    empty:
                      available &&
                      !draft.text &&
                      !draft.attachments.length &&
                      !turn &&
                      !locked &&
                      !error &&
                      !composing &&
                      !menu &&
                      !hovering,
                    accept: (text: string) => {
                      if (
                        !mounted.current ||
                        !available ||
                        store.get(draftKey) !== draft ||
                        locked ||
                        draft.text ||
                        draft.attachments.length ||
                        turn ||
                        error
                      )
                        return;
                      edit({ text });
                      undo.current = {
                        before: draft,
                        after: store.get(draftKey),
                        caret: 0,
                      };
                      focus(text.length);
                    },
                    input,
                  }}
                />
                {inline && !composing && (
                  <InlineFiles
                    input={input}
                    text={draft.text}
                    attachments={draft.attachments}
                    mentions={routing.mentions}
                  />
                )}
              </div>
            )}
            <div
              data-prompt-toolbar=""
              inert={recording}
              style={dictating ? { display: "none" } : undefined}
              className="mt-3.5 flex min-h-8 min-w-0 flex-nowrap items-center gap-0 text-muted-foreground inert:invisible @max-[27rem]/editor:mt-1.5"
            >
              {!waiting && (
                <PromptActions
                  label={tr("Add attachment")}
                  open={menu}
                  disabled={locked}
                  onOpenChange={(open) => {
                    if (open) suggest(undefined);
                    setMenu(open);
                  }}
                  actions={[
                    {
                      value: "attach",
                      icon: <Paperclip aria-hidden />,
                      label: "Attach images and files",
                      description: "Screenshots, photos, code or text",
                      disabled: remainingBytes(draft.attachments) <= 0,
                    },
                    {
                      value: "insert",
                      icon: <FileText aria-hidden />,
                      label: "Insert text from a file",
                      description: "Edit the text before sending",
                    },
                    {
                      value: "commands",
                      icon: <Slash aria-hidden />,
                      label: "Commands",
                    },
                  ]}
                  onAction={addAction}
                />
              )}
              {isCodex && (
                <PermissionMenu
                  device={device}
                  value={access.value}
                  disabled={locked || !editable}
                  onChange={(permission) =>
                    permission === "full" && access.value !== "full"
                      ? review(true)
                      : setPermission(permission)
                  }
                />
              )}
              <FullAccess
                device={device}
                open={confirm}
                close={() => review(false)}
                allow={() => {
                  if (confirm) setPermission("full");
                  review(false);
                }}
              />
              <FreehandAccess
                mode={mode}
                device={device}
                selected={
                  isFreehand && available && !turn ? catalog.choice : undefined
                }
                disabled={
                  locked ||
                  reading ||
                  !!turn ||
                  pending ||
                  !!error ||
                  !!problem ||
                  !provider
                }
                reset={() => {
                  close();
                  edit({});
                }}
              />
              <Slot
                name="composer.actions/v1"
                context={{ chat: selection.chat, turn }}
              />
              <div
                data-prompt-controls=""
                className="ml-auto flex min-w-0 shrink items-center gap-1 @max-[23rem]/editor:gap-0"
              >
                {!waiting && (
                  <ModelButton
                    selector={{
                      ...catalog,
                      previousChoice:
                        mode.active && baseProvider !== freehand
                          ? {
                              provider: baseProvider,
                              model:
                                draft.model ??
                                (baseProvider === provider?.providerId
                                  ? provider.model
                                  : undefined),
                              modelName: draft.modelName,
                              effort: draft.effort,
                              serviceTier: draft.serviceTier,
                              promptMode: draft.promptMode,
                              sessionOptions: draft.sessionOptions,
                            }
                          : undefined,
                      choose: (choice) =>
                        void setProvider(
                          choice?.provider ?? notes,
                          choice ?? undefined,
                        ),
                    }}
                    device={device}
                    nodeId={catalog.node}
                    lockedProvider={running}
                    disabled={locked || !!error || !provider}
                    open={options}
                    onOpenChange={setOptions}
                  />
                )}

                {bar ? bar.end(meter) : meter}
                <Slot
                  name="composer.voice/v1"
                  context={{
                    chat: selection.chat,
                    turn,
                    draftKey,
                    locked:
                      readOnly ||
                      (reading && !dictating) ||
                      composing ||
                      !!choices.length,
                    voiceBusy,
                    inline: voiceHost && {
                      target: voiceHost,
                      picker,
                      draft: draft.text,
                      content: (
                        <VoiceDraft
                          text={draft.text}
                          attachments={draft.attachments}
                          mentions={routing.mentions}
                        />
                      ),
                      attachment: !waiting && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={tr("Add attachment")}
                          title={tr("Add attachment")}
                          className="size-8 shrink-0 rounded-full text-muted-foreground"
                          disabled={
                            attachmentsLocked ||
                            remainingBytes(draft.attachments) <= 0
                          }
                          onClick={() => picker.current?.click()}
                        >
                          <Plus aria-hidden className="size-4" />
                        </Button>
                      ),
                    },
                    report: (error: string) => patch({ error }),
                    insert: (spoken: string) => {
                      const phrase = spoken.trim();
                      if (!mounted.current || readOnly || !phrase) return;
                      const before = store.get(draftKey);
                      if (before.busy || before.uncertain) return;
                      const separator =
                        !before.text || /\s$/.test(before.text) ? "" : " ";
                      const text = before.text + separator + phrase;
                      edit({ text, error: before.error });
                      undo.current = {
                        before,
                        after: store.get(draftKey),
                        caret: before.text.length,
                      };
                      close();
                      focus(text.length);
                    },
                  }}
                />
                {steerEligible && (
                  <Button
                    type="button"
                    size="icon"
                    variant="secondary"
                    aria-label={tr("Send a follow-up now")}
                    title={tr("Send a follow-up now")}
                    disabled={!enabled}
                    className="size-8 rounded-full"
                    onClick={() => void send(undefined, true)}
                  >
                    <Send className="size-3.5" />
                  </Button>
                )}
                {turn && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    aria-label={tr("Stop")}
                    title={tr("Stop")}
                    disabled={locked || !!error || unconfirmedStop === turn.id}
                    className="size-8 shrink-0 rounded-full bg-foreground/5 text-foreground hover:bg-foreground/10"
                    onClick={cancel}
                  >
                    <IconSwap
                      id={stopping ? "stopping" : "stop"}
                      className="relative"
                    >
                      {stopping ? (
                        <LoaderCircle
                          className="size-4 animate-spin motion-reduce:animate-none"
                          aria-hidden
                        />
                      ) : (
                        <Stop className="size-4 [--icon-fill:1]" aria-hidden />
                      )}
                    </IconSwap>
                  </Button>
                )}
                {!choices.length &&
                  (!running ||
                    draft.text.trim() ||
                    draft.attachments.length > 0) && (
                    <Button
                      type="submit"
                      size="icon"
                      disabled={!enabled}
                      aria-label={
                        waiting
                          ? tr("Send reply")
                          : queueing
                            ? tr("Queue message")
                            : tr("Send message")
                      }
                      title={
                        waiting
                          ? tr("Send reply")
                          : queueing
                            ? tr("Queue message")
                            : tr("Send message (Enter)")
                      }
                      className="size-8 shrink-0 rounded-full disabled:bg-foreground/[0.06] disabled:text-muted-foreground disabled:opacity-100"
                    >
                      <IconSwap
                        id={
                          draft.inFlight
                            ? "sending"
                            : queueing
                              ? "queue"
                              : "send"
                        }
                        className="relative"
                      >
                        {draft.inFlight ? (
                          <LoaderCircle
                            className="size-4 animate-spin motion-reduce:animate-none"
                            aria-hidden
                          />
                        ) : queueing ? (
                          <Icon glyph={enqueue} size={16} />
                        ) : (
                          <ArrowUp className="size-4" aria-hidden />
                        )}
                      </IconSwap>
                    </Button>
                  )}
              </div>
            </div>
          </div>
        </form>
        <div
          data-chat-destination=""
          className="pointer-events-auto flex min-h-[30px] min-w-0 items-center gap-1 px-1 text-xs leading-4 text-muted-foreground"
        >
          <Destination
            selection={selection}
            disabled={locked || reading}
            openWorktree={
              draft.operation || draft.createdChatId ? undefined : openWorktree
            }
          />
        </div>
        {length > 3600 && (
          <span
            role="status"
            className={
              length > 4096
                ? "ml-auto mt-1 block w-fit rounded-full bg-card px-2 text-xs text-destructive tabular-nums"
                : "ml-auto mt-1 block w-fit rounded-full bg-card px-2 text-xs text-muted-foreground"
            }
          >
            {length} / 4096
          </span>
        )}
      </div>
    </div>
  );
}

function keyFor(
  node: string | undefined,
  id: string,
  interaction?: string | null,
) {
  return `inf.composer.v1:${JSON.stringify([node, id, interaction ?? null])}`;
}

function Composer({
  store,
  selection,
}: {
  store: Drafts;
  selection: ComposerContext;
}) {
  const { t: tr } = useI18n("ui");
  const { state, selected } = useCore();
  const { chat, draft } = selection;
  const id = chat?.id ?? draft?.id;
  const node = state?.identity.nodeId;
  const transfer = useRef<{
    source: string;
    workspace: string;
    node?: string;
  } | null>(null);
  useLayoutEffect(() => {
    const next = transfer.current;
    if (!next) return;
    transfer.current = null;
    if (node === next.node && draft?.workspaceId === next.workspace)
      store.moveToWorktree(next.source, keyFor(node, draft.id));
  }, [node, draft?.id, draft?.workspaceId, store]);
  if (!id) return null;
  if (chat?.archived)
    return (
      <p className="px-4 py-5 text-center text-[13px] text-dim">
        {tr("Restore this chat from the archive to send messages.")}
      </p>
    );
  const turns = state?.turns.filter((t) => t.chatId === id) ?? [];
  const turn = turns.find(
    (t) => t.status === "running" || t.status === "waiting_for_input",
  );
  const draftKey = keyFor(state?.identity.nodeId, id, turn?.interactionId);
  return (
    <Editor
      key={JSON.stringify([permissionKey(state?.identity, selected), draftKey])}
      {...{ store, draftKey, selection, turn }}
      openWorktree={(workspace) => {
        transfer.current = { source: draftKey, workspace, node };
        selection.newChat?.(workspace);
      }}
      chatId={id}
      workspaceId={chat?.workspaceId ?? draft?.workspaceId ?? ""}
      last={turns.at(-1)}
    />
  );
}

export default defineView((ui) => {
  const store = new Drafts();
  ui.slots.add("chat.composer/v1", (selection: ComposerContext) => (
    <Composer store={store} selection={selection} />
  ));
});
