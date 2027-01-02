import check from "@iconify-icons/ph/check";
import copy from "@iconify-icons/ph/copy-simple";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Textarea } from "@inf.codes/ui/components/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { type Attachment, Icon, useI18n } from "@inf.codes/ui-runtime";
import { type ComponentProps, useEffect, useState } from "react";

export function Action({
  label,
  glyph,
  onClick,
  disabled,
  className = "",
}: {
  label: string;
  glyph: ComponentProps<typeof Icon>["glyph"];
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className={"text-dim max-[721px]:size-8 " + className}
            disabled={disabled}
            onClick={onClick}
            aria-label={label}
          />
        }
      >
        <Icon glyph={glyph} size={15} />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Copy({
  text,
  label = "Copy message",
}: {
  text: string;
  label?: string;
}) {
  const { t: tr } = useI18n("ui");
  const [state, set] = useState<"idle" | "success" | "manual">("idle");
  useEffect(() => {
    if (state !== "success") return;
    const timer = setTimeout(() => set("idle"), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      set("success");
    } catch {
      set("manual");
    }
  }
  return (
    <>
      <Action
        glyph={state === "success" ? check : copy}
        label={state === "success" ? tr("Copied") : label}
        onClick={copyText}
      />
      {state === "manual" && (
        <ManualCopy text={text} close={() => set("idle")} />
      )}
    </>
  );
}

export function ManualCopy({ text, close }: { text: string; close(): void }) {
  const { t: tr } = useI18n("ui");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogTitle>{tr("Copy text")}</DialogTitle>
        <Textarea
          readOnly
          aria-label={tr("Text to copy")}
          className="max-h-[50dvh] font-mono"
          value={text}
          ref={(element) => {
            element?.select();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Quoted skill references must stay inert when the draft is sent. */
export function quoteText(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^/gm, "> ")
    .replace(/(\p{White_Space})\$(?=[\w.-]+:[\w-])/gu, "$1\\$");
}

export type DraftAttachment =
  Attachment | (Omit<Attachment, "data"> & { blob: Blob });

/** This request only appends a draft. The composer acknowledges acceptance. */
export function compose(
  chatId: string,
  text: string,
  attachments?: DraftAttachment[],
) {
  const event = new CustomEvent("inf:compose", {
    cancelable: true,
    detail: { chatId, text, attachments },
  });
  if (window.dispatchEvent(event))
    throw Error(
      "Couldn’t add to the draft. Check the composer and available space.",
    );
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.download = name.replace(/[^\p{L}\p{N} ()_.-]/gu, "_").slice(-180);
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
