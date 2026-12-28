import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Quote } from "@inf.codes/ui/components/icons";
import { memo, type Ref, useEffect, useRef, useState } from "react";
import { chatIdentity } from "../chat-renderer/disclosure";
import { inlineFile, messageText } from "../chats/attachments";
import { useChatComposer, useDraftSurface } from "../chats/model";
import { selectedMath } from "./selection";

const SelectedText = memo(function SelectedText() {
  const [text, setText] = useState("");
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = new Set<Element>();
    function highlight(next: Set<Element>) {
      for (const host of active)
        if (!next.has(host)) host.removeAttribute("data-selected");
      for (const host of next)
        if (!active.has(host)) host.setAttribute("data-selected", "");
      active = next;
    }
    function refresh() {
      if (document.activeElement === button.current) return;
      const selected = selectedMath();
      if (!selected && !active.size) return;
      highlight(new Set(selected?.hosts));
      setText(selected?.text ?? "");
    }
    function copy(event: ClipboardEvent) {
      if (
        event.defaultPrevented ||
        !event.clipboardData ||
        (event.target instanceof Element &&
          event.target.closest("textarea,input,[contenteditable=true]"))
      )
        return;
      const selection = selectedMath()?.text;
      if (!selection) return;
      event.clipboardData.setData("text/plain", selection);
      event.preventDefault();
    }
    document.addEventListener("selectionchange", refresh);
    document.addEventListener("copy", copy);
    return () => {
      highlight(new Set());
      document.removeEventListener("selectionchange", refresh);
      document.removeEventListener("copy", copy);
    };
  }, []);

  return text && !text.includes(inlineFile) ? (
    <QuoteButton ref={button} text={text} clear={() => setText("")} />
  ) : null;
});

// Draft changes are relevant only while a selectable quote is present.
function QuoteButton({
  ref,
  text,
  clear,
}: {
  ref: Ref<HTMLButtonElement>;
  text: string;
  clear(): void;
}) {
  const { t } = useTranslation("latex");
  const { locked } = useChatComposer();
  const { draft, update, recording, annotationsBlocked } = useDraftSurface();
  if (locked || recording || annotationsBlocked) return null;
  const separator = draft.text && !draft.text.endsWith("\n") ? "\n" : "";
  const value = `${draft.text + separator}> ${text.trim()}\n\n`;
  const tooLong =
    Array.from(messageText({ ...draft, text: value })).length > 4096;
  return (
    <div className="flex items-center justify-end gap-2 py-1">
      {tooLong && (
        <span className="text-xs text-muted-foreground">{t("tooLong")}</span>
      )}
      <Button
        ref={ref}
        type="button"
        variant="secondary"
        className="min-h-10 sm:min-h-8"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          update((current) =>
            current === draft
              ? { ...current, text: value, status: "idle" }
              : current,
          );
          document.getSelection()?.removeAllRanges();
          clear();
        }}
        disabled={tooLong}
      >
        <Quote aria-hidden="true" />
        {t("quote")}
      </Button>
    </div>
  );
}

export function QuoteSelection({ state }: PluginContext) {
  const { id, nodeId } = useChatComposer();
  // A focused button keeps its selection while the user tabs to it. Retire
  // it in the same commit as the old history, even if both IDs are reused.
  return id ? <SelectedText key={chatIdentity(state, nodeId, id).key} /> : null;
}
