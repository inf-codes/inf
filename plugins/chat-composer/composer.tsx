import { useTranslation } from "@inf.codes/i18n";
import {
  ComposerActions,
  type Dispatch,
  PluginSlot,
} from "@inf.codes/plugin-sdk";
import {
  type PromptCommand,
  PromptInput,
} from "@inf.codes/ui/agents/prompt-input";
import { Button } from "@inf.codes/ui/components/button";
import {
  Bot,
  FileText,
  ListChecks,
  MonitorOff,
  Paperclip,
  Settings2,
  Slash,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { inlineFile, messageText } from "../chats/attachments";
import {
  type ChatSurface,
  canSend,
  type Delivery,
  type Draft,
} from "../chats/model";
import { editDraft } from "../chats/skills";
import { useComputers } from "../devices/display";
import { useAttachments } from "./attachments";
import { EmptyHintTarget, useEmptyHint } from "./empty-hint";
import { ModelButton } from "./model-button";
import { PermissionMenu } from "./permission-menu";
import { useSuggestions } from "./use-suggestions";

// Load slash commands on demand. A plugin sees only the request for a catalog,
// never the unsent draft. Ignore replies from a previously selected machine.
function useCommands(catalog: Delivery["commands"], text: string) {
  const [result, setResult] = useState<{
    load: Delivery["commands"];
    items: PromptCommand[];
  }>();
  const requested = /(?:^|\s)\/[\w.:-]*$/.test(text);
  useEffect(() => {
    if (!catalog || !requested || result?.load === catalog) return;
    let active = true;
    const timer = setTimeout(() => {
      void catalog().then(
        (items) => {
          if (active) setResult({ load: catalog, items });
        },
        () => {
          /* Keep typing available if the CLI has no catalog. */
        },
      );
    }, 75);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [catalog, requested, result]);
  return result && result.load === catalog ? result.items : undefined;
}

export function insertTextFile(
  text: string,
  name: string,
  body: string,
): string | undefined {
  if (!body.trim() || body.includes("\0")) return;
  const filename = name.replace(/[\p{Cc}\p{Cf}`]/gu, " ").trim();
  const fence = "`".repeat(
    Math.max(
      3,
      ...Array.from(body.matchAll(/`+/g), ([tick]) => tick.length + 1),
    ),
  );
  const next = [text, [filename, fence, body, fence].join("\n")]
    .filter(Boolean)
    .join("\n\n");
  return Array.from(next).length <= 4096 ? next : undefined;
}

interface ComposerProps {
  dispatch?: Dispatch;
  chatId?: string;
  projectId?: string;
  agentPanel?: ReactNode;
  selector?: Delivery["selector"];
  commands?: Delivery["commands"];
  mode?: Delivery["mode"];
  recording?: boolean;
  draft: Draft;
  update: ChatSurface["update"];
  setAnnotationsBlocked?: ChatSurface["setAnnotationsBlocked"];
  nodeId: string;
  nodes: string[];
  online: boolean;
  onTarget?: (nodeId: string) => void;
  onSend: () => void;
}

export function Composer({
  dispatch,
  chatId,
  projectId,
  agentPanel,
  selector,
  commands,
  mode = "send",
  recording = false,
  draft,
  update,
  setAnnotationsBlocked,
  nodeId,
  nodes,
  online,
  onTarget,
  onSend,
}: ComposerProps) {
  const { t } = useTranslation("chat-composer");
  const computer = useComputers();

  const wrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const composer = wrapper.current;
    const pane = composer?.parentElement;
    if (!composer || !pane || onTarget) return;

    // Both slots float over the same transcript. Publish one inset even
    // when the review and the input change height in the same frame.
    const widgets = pane.querySelector<HTMLElement>(
      ":scope > [data-chat-widgets]",
    );
    let fieldHeight = 0;
    let widgetHeight = 0;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height =
          entry.borderBoxSize[0]?.blockSize ??
          (entry.target as HTMLElement).offsetHeight;
        if (entry.target === composer) fieldHeight = height;
        else widgetHeight = height;
      }
      // A covered chat reports a zero size. Retain the last visible inset
      // so showing the chat does not briefly move the scroll position.
      const inset = `${fieldHeight + widgetHeight}px`;
      if (
        fieldHeight > 0 &&
        pane.style.getPropertyValue("--composer-height") !== inset
      )
        pane.style.setProperty("--composer-height", inset);
    });
    observer.observe(composer, { box: "border-box" });
    if (widgets) observer.observe(widgets, { box: "border-box" });
    // The pane outlives the keyed editor. Only a history with a composer
    // consumes this inset. Retain it until the next field reports its size
    // instead of laying out the whole thread once with a zero inset.
    return () => observer.disconnect();
  }, [onTarget]);

  const input = useRef<HTMLInputElement>(null);
  const attachments = useAttachments(wrapper, nodeId, draft, update, recording);
  const pending = useRef(0);
  const [fileError, setFileError] = useState(false);
  const [inserting, setInserting] = useState(false);
  const [showModels, setShowModels] = useState(0);
  const remoteCommands = useCommands(commands, draft.text);
  const localCommands: PromptCommand[] = [
    {
      value: "attach",
      label: t("addFiles"),
      icon: <Paperclip aria-hidden="true" />,
      run: attachments.open,
    },
    {
      value: "insert",
      label: t("attach"),
      icon: <FileText aria-hidden="true" />,
      run: () => input.current?.click(),
    },
  ];
  if (selector && mode !== "busy" && online) {
    localCommands.push({
      value: "model",
      label: t("chooseModel"),
      icon: <Bot aria-hidden="true" />,
      run: () => setShowModels((n) => n + 1),
    });
    const { choice } = selector;
    if (
      choice &&
      selector.providers.some(
        (agent) => agent.id === choice.provider && agent.plan,
      )
    ) {
      localCommands.push({
        value: "plan",
        label: t(choice.promptMode ? "planOff" : "planOn"),
        icon: <ListChecks aria-hidden="true" />,
        run: () => {
          selector.choose({
            ...choice,
            promptMode: choice.promptMode ? undefined : "plan",
          });
          focus();
        },
      });
    }
  }
  if (selector?.manage)
    localCommands.push({
      value: "providers",
      label: t("manageProviders"),
      icon: <Settings2 aria-hidden="true" />,
      run: selector.manage,
    });
  const availableCommands = [
    ...localCommands,
    ...(remoteCommands ?? []).filter(
      (command) => !localCommands.some((item) => item.value === command.value),
    ),
  ];
  const { text, status } = draft;
  const sending = status === "sending";
  const message = messageText(draft);
  const length =
    message.length > 3600 ? Array.from(message).length : message.length;
  const unknown = status === "unknownSend" || status === "unknownCreate";
  const picker = useSuggestions({
    dispatch,
    chatId,
    projectId,
    nodeId,
    draft,
    update,
    select: attachments.select,
    provider: selector?.choice?.provider,
    model: selector?.choice?.model,
    enabled: online && attachments.available && !attachments.reading,
  });
  const blocked = picker.reading || attachments.reading || !!picker.mismatch;
  const hint = useEmptyHint(
    !!chatId &&
      online &&
      !blocked &&
      !recording &&
      mode === "send" &&
      !attachments.over &&
      !inserting &&
      !picker.suggestions,
    draft,
    update,
    attachments.select,
  );
  useLayoutEffect(() => {
    setAnnotationsBlocked?.(blocked);
    return () => setAnnotationsBlocked?.(false);
  }, [blocked, setAnnotationsBlocked]);

  const allowed =
    !blocked && !recording && mode === "send" && canSend(draft, online);
  const statusLabel = nodeId
    ? t(online ? "connected" : "disconnected", { node: computer(nodeId).label })
    : t("noComputer");
  function machineIcon(id: string, available: boolean) {
    const Icon = available ? computer(id).Icon : MonitorOff;
    return (
      <span
        aria-hidden="true"
        className="relative inline-flex size-4 shrink-0 items-center justify-center"
      >
        <Icon className="size-3.5" />
        <StatusDot
          active={available}
          className={`absolute -right-0.5 bottom-0 ring-2 ring-card ${available ? "bg-card text-foreground" : "bg-background text-muted-foreground"}`}
        />
      </span>
    );
  }

  function change(text: string) {
    if (sending) return;
    if (text) hint.clear?.();
    update((previous) => ({
      ...editDraft(
        previous,
        previous.files?.length ? text : text.replaceAll(inlineFile, ""),
      ),
      status: unknown ? status : "idle",
    }));
  }

  const clearFileState = useEffectEvent(() => {
    if (fileError) setFileError(false);
    if (inserting) setInserting(false);
  });
  useLayoutEffect(() => {
    clearFileState();
    return () => {
      pending.current++;
    };
  }, [nodeId, draft]);

  function focus() {
    requestAnimationFrame(() =>
      attachments.editor.current?.focus({ preventScroll: true }),
    );
  }

  async function addFile(file: File) {
    const current = ++pending.current;
    setInserting(true);
    try {
      if (file.size > 4096 * 4) throw Error();
      const content = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      if (current !== pending.current) return;
      const next = insertTextFile(text, file.name, content);
      if (!next) throw Error();
      change(next);
      focus();
    } catch {
      if (current === pending.current) setFileError(true);
    } finally {
      if (current === pending.current) setInserting(false);
    }
  }

  return (
    <div
      ref={wrapper}
      data-chat-composer=""
      data-new-chat={onTarget ? "" : undefined}
      className="pointer-events-none relative shrink-0 bg-linear-to-t from-background from-[0.75rem] to-transparent to-[3.5rem] px-(--chat-gutter) pb-3 pt-2 text-(length:--text-ui) sm:pb-5"
    >
      <div className="@container/editor mx-auto max-w-3xl [&>[role=alert]]:pointer-events-auto [&>[role=alert]]:rounded-lg [&>[role=alert]]:bg-card [&>[role=alert]]:px-2">
        {(unknown || status === "failed" || status === "uploadFailed") && (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center gap-2 text-(length:--text-ui)"
          >
            {t(status)}
            {unknown && (
              <Button
                type="button"
                variant="outline"
                disabled={!online}
                onClick={() => update({ ...draft, status: "idle" })}
              >
                {t("checked")}
              </Button>
            )}
          </div>
        )}

        {fileError && (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {t("fileError")}
          </p>
        )}
        {picker.mismatch && (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {t(picker.mismatch)}
          </p>
        )}
        {attachments.input}
        <input
          ref={input}
          type="file"
          className="hidden"
          tabIndex={-1}
          aria-label={t("attach")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file && !sending && !unknown) void addFile(file);
          }}
        />
        {agentPanel && (
          <div className="pointer-events-auto mb-2">{agentPanel}</div>
        )}
        <PromptInput
          {...hint.props}
          recording={recording}
          editorRef={attachments.editor}
          attachments={attachments.props}
          value={text}
          onValueChange={change}
          onSubmit={() => {
            if (allowed) onSend();
          }}
          minRows={1}
          maxRows={6}
          readOnly={sending || unknown}
          aria-invalid={length > 4096}
          aria-label={t("message")}
          placeholder={t(onTarget ? "firstMessage" : "message")}
          labels={{ send: t(sending ? "sending" : "send") }}
          submitDisabled={!allowed}
          loading={mode === "busy"}
          className="pointer-events-auto border-input bg-card shadow-sm supports-backdrop-filter:bg-card/70 supports-backdrop-filter:backdrop-blur-lg focus-within:border-foreground/45 @max-[38rem]/editor:has-[[data-context-meter]]:mt-10"
          suggestions={picker.suggestions}
          onCaretChange={picker.onCaretChange}
          commands={sending || unknown ? undefined : availableCommands}
          actions={[
            {
              value: "attach",
              icon: <Paperclip aria-hidden="true" />,
              label: t("addFiles"),
              description: t("filesHint"),
              disabled: !attachments.available,
            },
            {
              value: "insert",
              icon: <FileText aria-hidden="true" />,
              label: t("attach"),
              description: t("attachHint"),
              disabled: sending || unknown,
            },
            {
              value: "commands",
              opensCommands: true,
              icon: <Slash aria-hidden="true" />,
              label: t("commands"),
              disabled: sending || unknown,
            },
          ]}
          onAction={(action) => {
            if (action === "attach") attachments.open();
            if (action === "insert") input.current?.click();
          }}
          leadingAction={
            <>
              {!sending && (
                <ComposerActions
                  onInsert={(prompt) => {
                    change(text ? `${text}\n${prompt}` : prompt);
                    focus();
                  }}
                />
              )}
              {onTarget ? (
                <SelectField
                  variant="ghost"
                  size="sm"
                  aria-label={`${t("computer")} · ${statusLabel}`}
                  title={statusLabel}
                  className="h-10 max-w-[18%] shrink-0 gap-1 px-1.5 font-normal text-muted-foreground sm:h-8 @max-[33rem]/editor:w-10 @max-[33rem]/editor:[&_[data-slot=select-value]]:justify-center @max-[33rem]/editor:[&_[data-slot=select-label]]:sr-only @max-[33rem]/editor:[&_[data-slot=select-icon]]:hidden"
                  disabled={
                    recording ||
                    sending ||
                    attachments.reading ||
                    !nodes.length ||
                    unknown
                  }
                  value={nodeId}
                  items={[
                    ...(!nodes.includes(nodeId)
                      ? [
                          {
                            value: nodeId,
                            label: computer(nodeId).label || t("computer"),
                            icon: machineIcon(nodeId, false),
                            disabled: true,
                          },
                        ]
                      : []),
                    ...nodes.map((node) => ({
                      value: node,
                      label: computer(node).label,
                      icon: machineIcon(node, true),
                    })),
                  ]}
                  onValueChange={onTarget}
                />
              ) : (
                <span
                  role="status"
                  title={statusLabel}
                  className="inline-flex max-w-[18%] min-w-0 shrink-0 items-center gap-1.5 px-1.5 text-muted-foreground"
                >
                  {machineIcon(nodeId, online)}
                  <span className="sr-only">{statusLabel}</span>
                  <span
                    aria-hidden="true"
                    className="truncate @max-[33rem]/editor:hidden"
                  >
                    {computer(nodeId).label}
                  </span>
                </span>
              )}
              <PluginSlot name="project" />
              {selector && (
                <ModelButton
                  selector={selector}
                  showRequest={showModels}
                  mode={mode}
                />
              )}
              <EmptyHintTarget value={hint.target}>
                <PluginSlot name="actions" />
              </EmptyHintTarget>
            </>
          }
          trailingAction={
            <>
              {selector && (
                <PermissionMenu
                  selector={selector}
                  disabled={
                    mode !== "send" ||
                    sending ||
                    unknown ||
                    !online ||
                    recording
                  }
                />
              )}
              {!agentPanel && <PluginSlot name="context" />}
              <PluginSlot name="voice" />
              <PluginSlot name="steer" />
            </>
          }
          submitAction={
            mode === "busy" ? <PluginSlot name="submit" /> : undefined
          }
        />
        {length > 3600 && (
          <span
            role="status"
            className={`mt-1 ml-auto block w-fit rounded-full bg-card px-2 text-xs tabular-nums ${length > 4096 ? "text-destructive" : "text-muted-foreground"}`}
          >
            {length} / 4096
          </span>
        )}
      </div>
    </div>
  );
}
