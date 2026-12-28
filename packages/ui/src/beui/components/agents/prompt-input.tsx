"use client";

// beui.dev/components/agents/prompt-input

import { AnimatePresence, motion } from "motion/react";
import {
  type ComponentProps,
  type FormEvent,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUp, ChevronDown, Stop } from "../../../components/icons";
import { useReducedMotion } from "../../../hooks/use-reduced-motion";
import { cn } from "../../../lib/utils";
import { EASE_OUT, SPRING_LAYOUT, SPRING_SWAP } from "../../lib/ease";
import { useRowCursor } from "../../lib/hooks/use-row-cursor";
import { useMessages } from "../../lib/i18n";
import { Button } from "../motion/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../motion/dropdown-menu";
import {
  MENU_ITEM_CLASS,
  MenuItemHighlight,
} from "../motion/menu/menu-item-highlight";
import { Tooltip } from "../motion/tooltip";
import { ClipResizeFrame } from "./clip-resize-frame";
import {
  objectMarker,
  PromptEditor,
  type PromptEditorHandle,
  type PromptToken,
} from "./prompt-editor";

/** One identity for the default, so the filtered list stays stable. */
const NO_COMMANDS: PromptCommand[] = [];

// WebKit can leave the end caret outside a capped textarea after a paste
// or a keyboard resize. Keep native scrolling for selections and edits
// elsewhere in the draft.
function revealEnd(field: HTMLTextAreaElement) {
  if (
    field === document.activeElement &&
    field.selectionStart === field.value.length
  )
    field.scrollTop = field.scrollHeight;
}

// The slash list rises in and drops away faster; rows fade in and out as the
// filter changes, and the rest slide into place.
const LIST_IN = { duration: 0.18, ease: EASE_OUT } as const;
const LIST_OUT = { duration: 0.12, ease: EASE_OUT } as const;
const ROW_OUT = { duration: 0.1, ease: EASE_OUT } as const;
const ROW_MOVE = {
  layout: SPRING_LAYOUT,
  opacity: { duration: 0.16, ease: EASE_OUT },
} as const;

/** English defaults. Override per instance with `labels`, or app-wide with `LocaleProvider`. */
export const promptInputMessages = {
  placeholder: "Ask the agent to do something…",
  label: "Prompt",
  addToPrompt: "Add to prompt",
  chooseModel: "Choose model",
  send: "Send prompt",
  stop: "Stop generating",
  commands: "Commands",
};

export type PromptInputMessages = typeof promptInputMessages;

export interface PromptModel {
  /** Unique key, passed to `onModelChange` and `onSubmit`. */
  value: string;
  /** Name shown in the model menu and on its trigger when selected. */
  label: ReactNode;
  /** Icon before the label in the menu and on the trigger. */
  icon?: ReactNode;
  /** Stops the model from being picked. */
  disabled?: boolean;
}

export interface PromptAction {
  /** Open the same list as typing /, including for a controlled textarea. */
  opensCommands?: boolean;
  /** Unique key, passed to `onAction` when the item is chosen. */
  value: string;
  /** Item text in the add menu. */
  label: ReactNode;
  /** Muted line under the label. */
  description?: ReactNode;
  /** Icon before the label. */
  icon?: ReactNode;
  /** Stops the item from being chosen. */
  disabled?: boolean;
}

export interface PromptCommand {
  /** A local command acts on the editor without sending the slash to the provider. */
  run?: () => void;
  /** What follows the slash: typing `/value` finds it, and picking it writes `/value ` into the prompt. */
  value: string;
  /** Name shown in the command list. Also matched while typing. */
  label: string;
  /** Muted line beside the label. */
  description?: ReactNode;
  /** Icon before the label. */
  icon?: ReactNode;
}

export interface PromptSuggestions {
  key: string;
  label: string;
  status?: string;
  items: PromptCommand[];
  pick: (value: string) => void;
}

export interface PromptInputProps
  extends Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "defaultValue" | "onChange" | "onSubmit" | "children"
  > {
  /** The prompt text, for controlled use. */
  value?: string;
  /** The initial prompt text when uncontrolled. Default: "" */
  defaultValue?: string;
  /** Called with the new text on every edit. */
  onValueChange?: (value: string) => void;
  /** Models listed in the model menu. Hidden when empty. */
  models?: PromptModel[];
  /** The selected model's value, for controlled use. */
  model?: string;
  /** The initial model when uncontrolled. Default: the first model */
  defaultModel?: string;
  /** Called with the model's value when a model is picked. */
  onModelChange?: (model: string) => void;
  /** Items in the add menu next to the input. Hidden when empty. */
  actions?: PromptAction[];
  /** Called with the action's value when an add menu item is chosen. */
  onAction?: (action: string) => void;
  /** Slash commands. Typing `/` at the start of a word lists them above the input. Hidden when empty. */
  commands?: PromptCommand[];
  /** A host can provide context-sensitive choices for the collapsed caret. */
  onCaretChange?: (position: number | null) => void;
  suggestions?: PromptSuggestions;
  /** Visual alternative to the placeholder, outside the editable value. */
  emptyHint?: ReactNode;
  /** Called with the command's value when a slash command is picked. */
  onCommand?: (command: string) => void;
  /** Called with the trimmed prompt and selected model on Enter or the send button. */
  onSubmit?: (value: string, model?: string) => void | Promise<void>;
  /** A message may consist of just an attachment. */
  hasAttachments?: boolean;
  recording?: boolean;
  editorRef?: Ref<PromptEditorHandle>;
  attachments?: {
    preview: ReactNode;
    tokens: PromptToken[];
    onEdit: (text: string, ids: string[]) => void;
  };
  /** Swaps send for a stop button and blocks new prompts. Default: false */
  loading?: boolean;
  /** Called when the stop button is pressed while loading. */
  onStop?: () => void;
  /** Height of the empty input, in text rows. Default: 2 */
  minRows?: number;
  /** Rows the input grows to before it scrolls. Default: 8 */
  maxRows?: number;
  /** Extra controls placed between the add menu and the model menu. */
  leadingAction?: ReactNode;
  /** Keep plugin actions mounted while the composer switches to stop mode. */
  trailingAction?: ReactNode;
  submitAction?: ReactNode;
  /** Disables submission while keeping the draft editable. */
  submitDisabled?: boolean;
  /** Override any built-in string. */
  labels?: Partial<PromptInputMessages>;
  /** Classes merged onto the form element. */
  className?: string;
}

export function PromptInput({
  value,
  defaultValue = "",
  onValueChange,
  models = [],
  model,
  defaultModel,
  onModelChange,
  actions = [],
  recording = false,
  editorRef,
  attachments,
  hasAttachments = !!attachments?.tokens.length,
  onAction,
  commands = NO_COMMANDS,
  suggestions,
  emptyHint,
  onCaretChange,
  onCommand,
  onSubmit,
  loading = false,
  onStop,
  minRows = 2,
  maxRows = 8,
  leadingAction,
  trailingAction,
  submitAction,
  submitDisabled = false,
  labels,
  className,
  disabled,
  placeholder,
  "aria-label": ariaLabel,
  onKeyDown,
  ...textareaProps
}: PromptInputProps) {
  const t = useMessages("promptInput", promptInputMessages, labels);
  const reduce = useReducedMotion();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inlineRef = useRef<PromptEditorHandle>(null);
  const editor = () => inlineRef.current ?? textareaRef.current;
  useImperativeHandle(
    editorRef,
    () => ({
      get selectionStart() {
        return editor()?.selectionStart ?? 0;
      },
      get selectionEnd() {
        return editor()?.selectionEnd ?? 0;
      },
      focus(options) {
        editor()?.focus(options);
      },
      setSelectionRange(start, end) {
        editor()?.setSelectionRange(start, end);
      },
    }),
    [],
  );
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [internalModel, setInternalModel] = useState(
    defaultModel ?? models[0]?.value,
  );
  const [actionsOpen, setActionsOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const addLabel = t("addToPrompt");
  const addTrigger = useMemo(
    () => (
      <Tooltip content={addLabel} side="top">
        <AddButton
          open={actionsOpen}
          reduce={reduce}
          disabled={disabled || loading}
          aria-label={addLabel}
        />
      </Tooltip>
    ),
    [actionsOpen, reduce, disabled, loading, addLabel],
  );
  const currentValue = value ?? internalValue;
  const currentModelValue = model ?? internalModel;
  const currentModel = models.find(
    (option) => option.value === currentModelValue,
  );
  const canSubmit =
    !recording &&
    (hasAttachments || Boolean(currentValue.trim())) &&
    !disabled &&
    !loading &&
    !submitDisabled;

  // Slash commands: the word before the caret, when it starts with `/`.
  const [caret, setCaret] = useState(currentValue.length);
  const [composing, setComposing] = useState(false);
  const inline = !!attachments?.tokens.length;
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (inline || composing || !field) return;
    const observer = new ResizeObserver(() => revealEnd(field));
    observer.observe(field);
    return () => observer.disconnect();
  }, [inline, composing]);
  function selection(start: number, end = start) {
    setCaret(start);
    if (!composing) onCaretChange?.(start === end && start >= 0 ? start : null);
  }
  // Escape closes the list for the slash it was opened by, until another one.
  const [dismissedAt, setDismissedAt] = useState(-1);
  const baseId = useId();
  const slash =
    caret >= 0 && commands.length
      ? /(?:^|\s)\/([\w.:-]*)$/.exec(currentValue.slice(0, caret))
      : null;
  const query = slash ? slash[1].toLowerCase() : "";
  const slashAt = slash ? caret - slash[1].length - 1 : -1;
  const matches =
    suggestions?.items ??
    (slash
      ? commands.filter(
          (command) =>
            command.value.toLowerCase().includes(query) ||
            command.label.toLowerCase().includes(query),
        )
      : NO_COMMANDS);
  const listOpen =
    !recording &&
    !disabled &&
    !composing &&
    !textareaProps.readOnly &&
    (!!suggestions || (matches.length > 0 && slashAt !== dismissedAt));
  const commandRows = matches.map((command) => ({ id: command.value }));
  const { activeIndex, moveTo, moveActive } = useRowCursor(
    commandRows,
    suggestions?.key ?? query,
  );
  const activeCommand = listOpen ? matches[activeIndex] : undefined;
  const hint =
    !currentValue &&
    !listOpen &&
    !composing &&
    !recording &&
    !loading &&
    !disabled &&
    !textareaProps.readOnly &&
    emptyHint;
  const listId = `${baseId}-commands`;
  const optionId = (value: string) =>
    `${baseId}-command-${encodeURIComponent(value)}`;
  // Pointer moves glide the highlight; arrow keys jump it, a spring would
  // only trail behind fast arrowing.
  const [glide, setGlide] = useState(false);

  useLayoutEffect(() => {
    if (!listOpen || glide || !activeCommand) return;
    document
      .getElementById(
        `${baseId}-command-${encodeURIComponent(activeCommand.value)}`,
      )
      ?.scrollIntoView({ block: "nearest" });
  }, [activeCommand?.value, listOpen, glide, baseId]);

  const pickCommand = (command: PromptCommand) => {
    if (suggestions) {
      suggestions.pick(command.value);
      return;
    }
    const inserted = command.run ? "" : `/${command.value} `;
    const next =
      currentValue.slice(0, slashAt) + inserted + currentValue.slice(caret);
    const nextCaret = slashAt + inserted.length;
    setValue(next);
    setCaret(nextCaret);
    onCommand?.(command.value);
    if (command.run) {
      command.run();
      return;
    }
    requestAnimationFrame(() => {
      editor()?.focus({ preventScroll: true });
      editor()?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  function openCommands() {
    // Programmatic updates do not send a textarea selection event in WebKit.
    const textarea = editor();
    const start = textarea?.selectionStart ?? currentValue.length;
    const before = currentValue.slice(0, start);
    const end = textarea?.selectionEnd ?? start;
    const suffix = currentValue.slice(end);
    const prefix = before.replace(/(^|\s)\/[\w.:-]*$/u, "$1");
    const slash = !prefix || /\s$/u.test(prefix) ? "/" : " /";
    const position = prefix.length + slash.length;
    const next = prefix + slash + suffix;
    const replaced =
      currentValue.slice(start, end).split(objectMarker).length - 1;
    if (replaced && attachments) {
      // Replacing a selection that spans tokens also removes those files.
      const ids = attachments.tokens.map((token) => token.id);
      ids.splice(before.split(objectMarker).length - 1, replaced);
      attachments.onEdit(next, ids);
    } else {
      setValue(next);
    }
    setDismissedAt(-1);
    setCaret(position);
    requestAnimationFrame(() => {
      editor()?.focus({ preventScroll: true });
      editor()?.setSelectionRange(position, position);
    });
  }

  const setValue = (next: string) => {
    if (value === undefined) setInternalValue(next);
    onValueChange?.(next);
  };

  const setModel = (next: string) => {
    if (model === undefined) setInternalModel(next);
    onModelChange?.(next);
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = currentValue.trim();
    if (!canSubmit) return;

    onSubmit?.(prompt, currentModelValue);
    if (value === undefined) setInternalValue("");
    editor()?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (listOpen && !event.defaultPrevented) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setGlide(false);
        moveActive(event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (
        (event.key === "Enter" && !event.shiftKey) ||
        (event.key === "Tab" && !event.shiftKey && activeCommand)
      ) {
        event.preventDefault();
        if (activeCommand && !event.repeat) pickCommand(activeCommand);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (suggestions) onCaretChange?.(null);
        else setDismissedAt(slashAt);
        return;
      }
    }
    if (
      event.defaultPrevented ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.isComposing
    ) {
      return;
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      window.matchMedia("(pointer: coarse)").matches
    )
      return;
    event.preventDefault();
    if (!event.repeat) submit();
  };

  return (
    <form
      onSubmit={submit}
      className={cn(
        "@container relative grid w-full rounded-2xl border border-border/80 bg-background p-2 sm:rounded-3xl sm:p-3 transition-[grid-template-rows,border-color] duration-200 ease-out focus-within:border-foreground/25 motion-reduce:transition-none [--voice-row:2.5rem] sm:[--voice-row:2rem]",
        recording
          ? "grid-rows-[minmax(var(--voice-row),0fr)]"
          : "grid-rows-[minmax(var(--voice-row),1fr)]",
        disabled && "opacity-60",
        className,
      )}
    >
      <div
        data-prompt-body=""
        onBlurCapture={() => onCaretChange?.(null)}
        onCompositionStart={() => {
          setComposing(true);
          onCaretChange?.(null);
        }}
        onCompositionEnd={() => {
          setComposing(false);
          const input = editor();
          if (input && input.selectionStart === input.selectionEnd)
            onCaretChange?.(input.selectionStart);
        }}
        inert={recording}
        className={cn(
          "min-h-0 min-w-0 transition-opacity duration-150 ease-out motion-reduce:transition-none",
          recording
            ? "overflow-clip opacity-0 duration-75"
            : "opacity-100 delay-75 motion-reduce:delay-0",
        )}
      >
        {/* The list rises a few px out of the input as it fades in, and drops
          back faster. Focus stays in the input, which drives it with the arrow
          keys. As you filter, its top edge glides (the list is anchored at its
          bottom, above the input), leaving rows fade and the rest slide into
          place, instead of the edge and rows jumping. */}
        <AnimatePresence>
          {listOpen ? (
            <motion.div
              key={suggestions ? "suggestions" : "commands"}
              initial={
                reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                reduce
                  ? { opacity: 0, pointerEvents: "none", transition: LIST_OUT }
                  : {
                      opacity: 0,
                      y: 4,
                      pointerEvents: "none",
                      transition: LIST_OUT,
                    }
              }
              transition={LIST_IN}
              style={{ transformOrigin: "bottom left" }}
              className="absolute inset-x-0 bottom-full z-20 mb-2"
            >
              <ClipResizeFrame edge="top" contentClassName="p-2">
                <div
                  id={listId}
                  role="listbox"
                  aria-label={suggestions?.label ?? t("commands")}
                  className="relative max-h-[min(15rem,38dvh)] overflow-y-auto overscroll-contain"
                >
                  <AnimatePresence
                    key={suggestions?.key}
                    initial={false}
                    mode="popLayout"
                  >
                    {matches.map((command, index) => {
                      const active = index === activeIndex;
                      return (
                        <motion.button
                          layout={reduce ? false : "position"}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0, transition: ROW_OUT }}
                          transition={ROW_MOVE}
                          key={command.value}
                          id={optionId(command.value)}
                          type="button"
                          role="option"
                          title={
                            suggestions &&
                            typeof command.description === "string"
                              ? command.description
                              : undefined
                          }
                          aria-selected={active}
                          tabIndex={-1}
                          onPointerMove={(event) => {
                            if (active || event.pointerType === "touch") return;
                            setGlide(true);
                            moveTo(command.value);
                          }}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => pickCommand(command)}
                          className={cn(
                            MENU_ITEM_CLASS,
                            "cursor-default gap-2.5 text-foreground",
                          )}
                        >
                          {active ? (
                            <MenuItemHighlight
                              layoutId={`${baseId}-command-highlight`}
                              reduce={reduce}
                              instant={!glide}
                            />
                          ) : null}
                          {command.icon ? (
                            <span
                              aria-hidden="true"
                              className="flex shrink-0 text-muted-foreground [&_svg]:size-4"
                            >
                              {command.icon}
                            </span>
                          ) : null}
                          {suggestions ? (
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">
                                {command.label}
                              </span>
                              {command.description && (
                                <span className="block truncate text-xs text-muted-foreground">
                                  {command.description}
                                </span>
                              )}
                            </span>
                          ) : (
                            <>
                              <span className="shrink-0">{command.label}</span>
                              {command.description ? (
                                <span className="min-w-0 truncate text-xs text-muted-foreground">
                                  {command.description}
                                </span>
                              ) : null}
                              <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
                                /{command.value}
                              </span>
                            </>
                          )}
                        </motion.button>
                      );
                    })}
                  </AnimatePresence>
                </div>
                {suggestions?.status && (
                  <div
                    role="status"
                    className="px-3 py-2 text-xs text-muted-foreground"
                  >
                    {suggestions.status}
                  </div>
                )}
              </ClipResizeFrame>
            </motion.div>
          ) : null}
        </AnimatePresence>
        {attachments?.preview}
        {attachments?.tokens.length ? (
          <PromptEditor
            ref={inlineRef}
            value={currentValue}
            readOnly={disabled || textareaProps.readOnly}
            attributes={{
              role: "textbox",
              "aria-multiline": "true",
              "aria-label": ariaLabel ?? t("label"),
              "aria-readonly": String(!!(disabled || textareaProps.readOnly)),
              ...(textareaProps["aria-invalid"] && { "aria-invalid": "true" }),
              ...(listOpen && {
                "aria-controls": listId,
                "aria-autocomplete": "list",
              }),
              ...(activeCommand && {
                "aria-activedescendant": optionId(activeCommand.value),
              }),
            }}
            maxRows={maxRows}
            minRows={minRows}
            tokens={attachments.tokens}
            onCaret={selection}
            onKey={handleKeyDown}
            onEdit={(text, ids) => {
              setDismissedAt(-1);
              attachments.onEdit(text, ids);
            }}
          />
        ) : (
          <div className="relative min-w-0">
            {/* Let the mirror size the input in the same layout pass. Its
                height survives wrapping, trailing newlines and a hidden pane
                without a synchronous scrollHeight read or a resize callback. */}
            <div
              aria-hidden="true"
              className="pointer-events-none invisible overflow-hidden whitespace-pre-wrap px-2 py-1.5 text-(length:--text-message) leading-6 [overflow-wrap:break-word]"
              style={{
                minHeight: `min(28dvh, var(--prompt-max-height, 100dvh), ${minRows * 1.5 + 0.75}rem)`,
                maxHeight: `min(28dvh, var(--prompt-max-height, 100dvh), ${maxRows * 1.5 + 0.75}rem)`,
              }}
            >
              {`${currentValue}\u200b`}
            </div>
            <textarea
              ref={textareaRef}
              value={currentValue}
              disabled={disabled}
              placeholder={hint ? "" : (placeholder ?? t("placeholder"))}
              aria-label={ariaLabel ?? t("label")}
              rows={minRows}
              {...textareaProps}
              aria-autocomplete={
                commands.length || listOpen ? "list" : undefined
              }
              aria-controls={listOpen ? listId : undefined}
              aria-activedescendant={
                activeCommand ? optionId(activeCommand.value) : undefined
              }
              onChange={(event) => {
                setDismissedAt(-1);
                if (
                  !composing &&
                  event.target.value.length > currentValue.length + 1
                )
                  revealEnd(event.target);
                setValue(event.target.value);
                selection(
                  event.target.selectionStart,
                  event.target.selectionEnd,
                );
              }}
              onSelect={(event) =>
                selection(
                  event.currentTarget.selectionStart,
                  event.currentTarget.selectionEnd,
                )
              }
              onKeyDown={(event) => {
                onKeyDown?.(event);
                if (!event.defaultPrevented) handleKeyDown(event.nativeEvent);
              }}
              className="scrollbar-hide absolute inset-0 block h-full w-full resize-none overflow-y-auto overscroll-contain bg-transparent px-2 py-1.5 text-(length:--text-message) leading-6 text-foreground outline-none placeholder:text-muted-foreground"
            />
            {hint}
          </div>
        )}

        <div
          data-prompt-toolbar=""
          className="mt-2 flex min-h-8 min-w-0 flex-nowrap items-center gap-1 @max-[23rem]:gap-0.5"
        >
          {actions.length ? (
            // The library menu: arrow keys and typeahead, a highlight that
            // glides between rows, and no animation when the keyboard opens it.
            <DropdownMenu open={actionsOpen} onOpenChange={setActionsOpen}>
              {addTrigger}
              <DropdownMenuContent
                side="top"
                align="start"
                sideOffset={8}
                className="w-72"
              >
                {actions.map((action) => (
                  <DropdownMenuItem
                    key={action.value}
                    disabled={action.disabled}
                    onSelect={() =>
                      action.opensCommands
                        ? openCommands()
                        : onAction?.(action.value)
                    }
                    textValue={
                      typeof action.label === "string"
                        ? action.label
                        : undefined
                    }
                    className="items-start"
                  >
                    {action.icon ? (
                      <span aria-hidden="true" className="mt-0.5 flex shrink-0">
                        {action.icon}
                      </span>
                    ) : null}
                    {/* One line each: a menu row is read at a glance. */}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{action.label}</span>
                      {action.description ? (
                        <span className="block truncate text-xs leading-4 text-muted-foreground">
                          {action.description}
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {leadingAction}
          {models.length ? (
            // The same menu as the plus: a model is a pick from a short list,
            // with the check at the end of the chosen row.
            <DropdownMenu open={modelsOpen} onOpenChange={setModelsOpen}>
              <DropdownMenuTrigger disabled={disabled || loading}>
                <button
                  type="button"
                  disabled={disabled || loading}
                  className="inline-flex h-8 min-w-0 max-w-52 items-center gap-1.5 rounded-full px-3 text-xs text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground"
                >
                  {currentModel?.icon ? (
                    <span
                      aria-hidden="true"
                      className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5"
                    >
                      {currentModel.icon}
                    </span>
                  ) : null}
                  <span className="truncate">
                    {currentModel?.label ?? t("chooseModel")}
                  </span>
                  <motion.span
                    aria-hidden="true"
                    animate={{ rotate: modelsOpen ? 180 : 0 }}
                    transition={reduce ? { duration: 0 } : SPRING_SWAP}
                    className="flex shrink-0"
                  >
                    <ChevronDown className="size-3.5" />
                  </motion.span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="start"
                sideOffset={8}
                className="w-56"
              >
                <DropdownMenuRadioGroup
                  value={currentModelValue ?? ""}
                  onValueChange={setModel}
                >
                  {models.map((option) => (
                    <DropdownMenuRadioItem
                      key={option.value}
                      value={option.value}
                      disabled={option.disabled}
                      closeOnSelect
                      textValue={
                        typeof option.label === "string"
                          ? option.label
                          : undefined
                      }
                    >
                      {option.icon ? (
                        <span aria-hidden="true" className="flex shrink-0">
                          {option.icon}
                        </span>
                      ) : null}
                      <span className="min-w-0 truncate">{option.label}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          <div
            data-prompt-controls=""
            className="ml-auto flex shrink-0 items-center gap-1 @max-[23rem]:gap-0"
          >
            {trailingAction}
            <span className="relative flex">
              {submitAction ?? (
                <Tooltip content={loading ? t("stop") : t("send")} side="top">
                  <Button
                    type={loading ? "button" : "submit"}
                    size="icon"
                    disabled={loading ? !onStop : !canSubmit}
                    aria-label={loading ? t("stop") : t("send")}
                    onClick={loading ? onStop : undefined}
                    className={cn(
                      "size-8 rounded-full",
                      // Nothing to send: a quiet gray chip, not a dimmed primary. It
                      // lights up the moment there is a prompt.
                      !loading &&
                        !canSubmit &&
                        "bg-foreground/[0.06] text-muted-foreground disabled:opacity-100",
                    )}
                  >
                    <AnimatePresence initial={false} mode="popLayout">
                      <motion.span
                        key={loading ? "stop" : "send"}
                        // A little blur melts the arrow into the square, so the swap
                        // reads as one icon changing rather than two crossing.
                        initial={
                          reduce
                            ? { opacity: 1 }
                            : {
                                opacity: 0,
                                y: 3,
                                scale: 0.8,
                                filter: "blur(2px)",
                              }
                        }
                        animate={{
                          opacity: 1,
                          y: 0,
                          scale: 1,
                          filter: "blur(0px)",
                        }}
                        exit={
                          reduce
                            ? { opacity: 0 }
                            : {
                                opacity: 0,
                                y: -3,
                                scale: 0.8,
                                filter: "blur(2px)",
                              }
                        }
                        transition={reduce ? { duration: 0 } : SPRING_SWAP}
                        className="grid place-items-center"
                      >
                        {loading ? (
                          <Stop className="size-3 [--icon-fill:0.72]" />
                        ) : (
                          <ArrowUp className="size-4" />
                        )}
                      </motion.span>
                    </AnimatePresence>
                  </Button>
                </Tooltip>
              )}
              {/* Custom submit actions own their busy indicator. */}
              <AnimatePresence>
                {loading && !submitAction ? (
                  <motion.svg
                    key="working"
                    aria-hidden="true"
                    viewBox="0 0 40 40"
                    initial={{ opacity: 0, scale: reduce ? 1 : 0.9 }}
                    animate={{ opacity: 1, scale: 1, rotate: reduce ? 0 : 360 }}
                    exit={{
                      opacity: 0,
                      transition: { duration: 0.15, ease: EASE_OUT },
                    }}
                    transition={{
                      opacity: { duration: 0.2, ease: EASE_OUT },
                      scale: { duration: 0.2, ease: EASE_OUT },
                      rotate: {
                        duration: 1,
                        ease: "linear",
                        repeat: Number.POSITIVE_INFINITY,
                      },
                    }}
                    className="pointer-events-none absolute -inset-1 size-10 text-primary"
                  >
                    <circle
                      cx="20"
                      cy="20"
                      r="19"
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity={0.15}
                      strokeWidth="1.5"
                    />
                    <circle
                      cx="20"
                      cy="20"
                      r="19"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeDasharray="30 90"
                    />
                  </motion.svg>
                ) : null}
              </AnimatePresence>
            </span>
          </div>
        </div>
      </div>
    </form>
  );
}

/**
 * The plus that opens the add menu. Its own component so the tooltip around it
 * and the menu trigger inside both reach the button: the plus turns into a
 * cross while the menu is open.
 */
function AddButton({
  open,
  reduce,
  ...props
}: ComponentProps<typeof Button> & { open: boolean; reduce: boolean }) {
  return (
    <DropdownMenuTrigger disabled={props.disabled}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        {...props}
        className="size-8 shrink-0 rounded-full data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground"
      >
        <motion.span
          aria-hidden="true"
          animate={{ rotate: open ? 45 : 0 }}
          transition={reduce ? { duration: 0 } : SPRING_SWAP}
          className="flex"
        >
          <svg
            aria-hidden="true"
            className="size-4"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="1.5"
          >
            <path d="M3 8h10M8 3v10" />
          </svg>
        </motion.span>
      </Button>
    </DropdownMenuTrigger>
  );
}
