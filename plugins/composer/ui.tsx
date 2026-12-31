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
  Send,
  Slash,
  Stop,
} from "@inf.codes/ui/components/icons";
import { Textarea } from "@inf.codes/ui/components/textarea";
import {
  defineView,
  errorMessage,
  Icon,
  type Selection,
  Slot,
  type Turn,
  useCore,
} from "@inf.codes/ui-runtime";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
} from "./files";
import { deleteInline, InlineFiles, insertInline } from "./inline-files";
import { ModelButton } from "./model-button";
import { type Choice, codex, notes, usesAcp } from "./models";
import { Destination, Usage, useDevice } from "./options";
import { FullAccess, PermissionMenu } from "./permission-menu";
import { Previews } from "./previews";
import { useProvider } from "./provider";
import { Queue } from "./queue";
import { type Trigger, trigger, useSuggestions } from "./suggestions";

type Preference = {
  providerId: string;
  suggestedProviderId?: string;
  model?: string;
  revision: number;
};
type Props = {
  store: Drafts;
  draftKey: string;
  selection: Selection;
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
  const { state, call, plugin, query, error } = useCore();
  const fresh = !!selection.draft && !selection.chat;
  const mounted = useRef(false);
  const undo = useRef<
    { before: Draft; after: Draft; caret: number } | undefined
  >(undefined);
  const [composing, setComposing] = useState(false);
  const [automationHint, setAutomationHint] = useState(false);
  const [reading, setReading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [stopping, setStopping] = useState(false);
  const preparing = useRef(false);
  const imports = useRef<{ source: File[] | string; replace?: Trigger }[]>([]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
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
  const providerId =
    turn?.providerId ??
    draft.selectedProvider ??
    (!last || last.providerId === suggestion ? suggestion : undefined) ??
    provider?.providerId ??
    "";
  const device = useDevice();
  const savedModel =
    providerId === provider?.providerId ? provider.model : undefined;
  const catalog = useProvider(
    providerId,
    !draft.model && savedModel ? { ...draft, model: savedModel } : draft,
    last,
    revision,
  );
  const { providers, available } = catalog;
  const [confirm, review] = useState(false);
  const [unconfirmedStop, setUnconfirmedStop] = useState<string>();
  useEffect(() => {
    // On navigation getProvider has not resolved on the first render.
    // Clear only once we know the chosen provider changed or is unavailable.
    if (
      error ||
      problem ||
      ((providerId || provider) && (!available || providerId !== codex))
    ) {
      review(false);
      const current = store.get(draftKey);
      if (current.permission)
        store.set(draftKey, { ...current, permission: undefined });
    }
  }, [store, draftKey, error, problem, available, providerId, provider]);
  const isCodex = available && providerId === codex && !waiting;
  const isAcp = available && usesAcp(providerId);
  const length = lengthOf(draft.text);
  const readOnly = !!(
    draft.busy ||
    draft.uncertain ||
    changing ||
    (turn && unconfirmedStop === turn.id)
  );
  const locked = readOnly || recording;
  const canSend =
    !reading && !locked && !error && available && (waiting || !problem);
  const enabled =
    canSend &&
    (!!draft.text.trim() || !!draft.attachments.length) &&
    length <= 4096;
  const usage =
    last?.providerId === providerId &&
    (!draft.model || last.model === draft.model)
      ? last.usage
      : undefined;

  function patch(changes: Partial<Draft>) {
    store.set(draftKey, { ...store.get(draftKey), ...changes });
  }
  function edit(changes: Partial<Draft>) {
    undo.current = undefined;
    patch({ error: undefined, operation: undefined, ...changes });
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
      !draft.attachments.length ||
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
    if (!field || !draft.attachments.length) return;
    const beforeInput = (event: Event) => nativeDelete(event as InputEvent);
    field.addEventListener("beforeinput", beforeInput);
    return () => field.removeEventListener("beforeinput", beforeInput);
  }, [draft.attachments.length]);

  const steerEligible =
    running &&
    turn.canSteer === true &&
    isCodex &&
    !draft.attachments.length &&
    !!draft.text.trim() &&
    !/(?:^|\s)\$[\p{L}_]/u.test(draft.text);
  async function send(answer?: string, steer = false) {
    const live = store.get(draftKey);
    if (
      !canSend ||
      preparing.current ||
      (!answer && !enabled) ||
      live.busy ||
      live.permission !== draft.permission ||
      (steer && !steerEligible)
    )
      return;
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
        if (store.get(draftKey).permission !== draft.permission)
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
        const result = await plugin<{ id: string; chatId?: string }>(
          "inf.conversation",
          operation.method,
          {
            chatId: destination,
            providerId,
            text,
            operationId: operation.id,
            ...(attachments.length ? { attachments } : {}),
            ...(providerId === "inf.dots"
              ? { model: draft.model ?? savedModel }
              : {}),
            ...(isCodex || isAcp
              ? {
                  model: draft.model ?? savedModel,
                  effort: draft.effort,
                  serviceTier: draft.serviceTier,
                  promptMode: draft.promptMode,
                }
              : {}),
            ...(isAcp ? { sessionOptions: draft.sessionOptions } : {}),
            ...(isCodex ? { permission: draft.permission ?? "read-only" } : {}),
          },
        );
        if (!result?.id || (result.chatId && result.chatId !== destination))
          throw Error("outcome_unknown");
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
        permission: isCodex ? store.chatPermission(draftKey) : undefined,
      };
      if (fresh) {
        const key = keyFor(state?.identity.nodeId, destination);
        const existing = store.get(key);
        if (
          !existing.text &&
          !existing.attachments.length &&
          !existing.busy &&
          !existing.operation &&
          !existing.permission &&
          !existing.selectedProvider &&
          !existing.model
        )
          store.set(key, next);
        store.set(draftKey, { text: "", attachments: [] });
        if (mounted.current) selection.openChat(destination);
      } else store.set(draftKey, next);
    } catch (reason) {
      if (store.get(draftKey).operation?.id !== operation.id) return;
      const message = errorMessage(reason);
      const unknown = unknownOutcome(reason);
      patch({
        busy: false,
        inFlight: undefined,
        error: unknown ? undefined : message,
        uncertain: unknown ? phase : undefined,
        ...(unknown ? { permission: store.chatPermission(draftKey) } : {}),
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
    const options = {
      model: next?.model,
      modelName: next?.modelName,
      effort: next?.effort,
      promptMode: next?.promptMode,
      serviceTier: next?.serviceTier,
      sessionOptions: next?.sessionOptions,
      ...(id !== providerId ? { permission: undefined } : {}),
    };
    if (selection.draft) {
      edit({ ...options, selectedProvider: id });
      return;
    }
    if (id === providerId && id !== suggestion) {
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
      edit(options);
    } catch (reason) {
      patch({ error: errorMessage(reason) });
    } finally {
      setChanging(false);
    }
  }

  async function attach(source: File[] | string, replace?: Trigger) {
    if (locked || waiting || store.get(draftKey).busy) return;
    imports.current.push({ source, replace });
    if (preparing.current) return;
    close();
    preparing.current = true;
    setReading(true);
    patch({ error: undefined });
    try {
      while (imports.current.length && mounted.current) {
        const batch = imports.current.shift();
        if (!batch) break;
        const { source, replace } = batch;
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
          const start =
            replace?.offset ??
            input.current?.selectionStart ??
            live.text.length;
          const end = replace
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
          focus(next.caret);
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
      waiting ||
      locked ||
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
      edit({ text, attachments, permission: store.chatPermission(draftKey) });
      close();
      focus(text.length);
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
        waiting || locked || preparing.current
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
    acpCommands: catalog.commands,
    workspaceId,
    current,
    codex: isCodex && !error,
    acpProvider: isAcp && !error ? providerId : undefined,
    plan: isCodex && (!!draft.promptMode || (catalog.selected?.plan ?? true)),
    planned: !!draft.promptMode,
    close,
    select: ({ file, action, skill, command }) => {
      if (locked) return;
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
    ((waiting || provider) && !available
      ? turn
        ? "Provider unavailable on this computer."
        : "Provider unavailable. Choose a different provider."
      : "");
  return (
    <div
      ref={fresh ? undefined : measureComposer}
      data-chat-composer=""
      data-new-chat={fresh ? "" : undefined}
      className="pointer-events-none relative flex min-h-0 max-h-[calc(100%-5rem)] shrink-0 flex-col bg-linear-to-t from-background from-[0.75rem] to-transparent to-[3.5rem] px-[var(--chat-gutter,0.75rem)] pb-1 text-(length:--text-ui) sm:pb-2"
    >
      <div
        data-chat-widgets=""
        className="pointer-events-auto relative mx-auto max-h-[35cqh] w-full max-w-3xl space-y-2 overflow-y-auto overscroll-contain empty:hidden"
      >
        <Slot name="chat.widgets/v1" context={{ chat: selection.chat, turn }} />
        <Slot
          name="composer.context/v1"
          context={{
            ...selection,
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
      </div>
      <div
        data-chat-field=""
        className="@container/editor relative mx-auto mt-2 w-full max-w-3xl flex-none"
      >
        <form
          ref={form}
          aria-label="Message composer"
          className="pointer-events-auto relative min-w-0 rounded-[14px] border border-input bg-card p-1.5 shadow-sm transition-[border-color] duration-200 ease-out focus-within:border-foreground/25 motion-reduce:transition-none supports-backdrop-filter:bg-card/90 supports-backdrop-filter:backdrop-blur-lg"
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
            inert={recording}
            className="min-w-0 inert:invisible"
          >
            {suggestions.list}
            {turn && unconfirmedStop === turn.id && (
              <div
                role="alert"
                className="mb-2 flex flex-wrap items-center gap-2 px-2 text-[13px]"
              >
                <span>
                  Stop not confirmed. Check the active turn before trying again.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!error}
                  onClick={() => setUnconfirmedStop(undefined)}
                >
                  I checked
                </Button>
              </div>
            )}
            {draft.uncertain && (
              <div
                role="alert"
                className="mb-2 flex flex-wrap items-center gap-2 px-2 text-[13px]"
              >
                <span>
                  Delivery not confirmed. Check{" "}
                  {draft.uncertain === "creation"
                    ? "your chat list"
                    : "the chat and queue"}{" "}
                  before trying again.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!!error}
                  onClick={() => patch({ uncertain: undefined })}
                >
                  I checked
                </Button>
              </div>
            )}
            {messageError && (
              <p
                role="alert"
                className="mb-2 px-2 text-[13px] text-danger wrap-anywhere"
              >
                {messageError}
                {problem && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => retry((n) => n + 1)}
                  >
                    Retry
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
                  title="Allow this action?"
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
                Drop to attach files
              </div>
            )}
            <Previews
              files={draft.attachments}
              busy={locked || reading}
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
                focus(Math.min(caret, text.length));
              }}
            />
            {reading ? (
              <p
                role="status"
                className="inline-flex items-center gap-1 px-2 text-xs text-muted-foreground"
              >
                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                Preparing attachments…
              </p>
            ) : (
              draft.attachments.some(resized) && (
                <p className="px-2 text-xs text-muted-foreground">
                  Large images were compressed for sending.
                </p>
              )
            )}
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label="Choose attachments"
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
              aria-label="Choose text file"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void insertText(file);
              }}
            />
            {!choices.length && (
              <div className="relative min-w-0">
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
                  aria-label={waiting ? "Reply" : "Message"}
                  aria-invalid={length > 4096}
                  aria-autocomplete={waiting ? undefined : "list"}
                  aria-controls={
                    suggestions.active ? "composer-suggestions" : undefined
                  }
                  aria-activedescendant={suggestions.selectedId}
                  className="absolute inset-0 block h-full min-h-0 w-full resize-none overflow-y-auto overscroll-contain rounded-none border-0 bg-transparent px-2 py-1.5 text-(length:--text-message) leading-6 text-foreground outline-none placeholder:text-muted-foreground placeholder:opacity-100 focus-visible:ring-0 [scrollbar-width:none] pointer-coarse:text-base md:text-(length:--text-message)"
                  placeholder={
                    waiting
                      ? "Type your reply…"
                      : automationHint
                        ? "Describe the task and when to run it…"
                        : queueing
                          ? "Queue a follow-up…"
                          : fresh
                            ? "Start a new chat…"
                            : "Ask anything, @ or /"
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
                {!!draft.attachments.length && !composing && (
                  <InlineFiles
                    input={input}
                    text={draft.text}
                    attachments={draft.attachments}
                  />
                )}
              </div>
            )}
            <div
              data-prompt-toolbar=""
              inert={recording}
              className="mt-3.5 flex min-h-8 min-w-0 flex-nowrap items-center gap-0 text-muted-foreground inert:invisible @max-[27rem]/editor:mt-1.5"
            >
              {!waiting && (
                <PromptActions
                  label="Add attachment"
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
                  value={draft.permission}
                  disabled={locked || !!error || !!problem}
                  onChange={(permission) =>
                    permission === "full" && draft.permission !== "full"
                      ? review(true)
                      : edit({ permission })
                  }
                />
              )}
              <FullAccess
                device={device}
                open={confirm}
                close={() => review(false)}
                allow={() => {
                  if (confirm && isCodex && !locked && !error && !problem)
                    edit({ permission: "full" });
                  review(false);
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

                {usage && <Usage {...usage} />}
                <Slot
                  name="composer.voice/v1"
                  context={{
                    chat: selection.chat,
                    turn,
                    draftKey,
                    locked:
                      readOnly || reading || composing || !!choices.length,
                    voiceBusy: setRecording,
                    report: (error: string) => patch({ error }),
                    insert: (spoken: string) => {
                      const phrase = spoken.trim();
                      if (!mounted.current || readOnly || !phrase) return;
                      const before = store.get(draftKey);
                      if (before.busy || before.uncertain) return;
                      const separator =
                        !before.text || /\s$/.test(before.text) ? "" : " ";
                      const text = before.text + separator + phrase;
                      edit({
                        text,
                        permission: store.chatPermission(draftKey),
                      });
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
                    aria-label="Send a follow-up now"
                    title="Send a follow-up now"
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
                    aria-label="Stop"
                    title="Stop"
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
                          ? "Send reply"
                          : queueing
                            ? "Queue message"
                            : "Send message"
                      }
                      title={
                        waiting
                          ? "Send reply"
                          : queueing
                            ? "Queue message"
                            : "Send message (Enter)"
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
          className="pointer-events-auto flex min-h-[30px] min-w-0 items-center gap-0.5 px-1.5 text-[0.6875rem] leading-4 text-muted-foreground"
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
  selection: Selection;
}) {
  const { state, error } = useCore();
  const { chat, draft } = selection;
  const id = chat?.id ?? draft?.id;
  const node = state?.identity.nodeId;
  const connection =
    state &&
    !error &&
    state.plugins.some(
      (p) =>
        p.provider?.id === codex &&
        p.enabled !== false &&
        p.configured !== false,
    )
      ? JSON.stringify([state.identity.networkId, node])
      : undefined;
  useLayoutEffect(() => store.bindConnection(connection), [store, connection]);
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
        Restore this chat from the archive to send messages.
      </p>
    );
  const turns = state?.turns.filter((t) => t.chatId === id) ?? [];
  const turn = turns.find(
    (t) => t.status === "running" || t.status === "waiting_for_input",
  );
  const draftKey = keyFor(state?.identity.nodeId, id, turn?.interactionId);
  return (
    <Editor
      key={JSON.stringify([state?.identity.networkId, draftKey])}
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
  ui.slots.add("chat.composer/v1", (selection: Selection) => (
    <Composer store={store} selection={selection} />
  ));
});
