import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { FileText, X } from "@inf.codes/ui/components/icons";
import { useSwipeDown } from "@inf.codes/ui/hooks/use-swipe-down";
import type { ComposerContext } from "@inf.codes/ui-runtime";
import { useI18n } from "@inf.codes/ui-runtime";
import { useState } from "react";
import { type Attachment, contents, size } from "./files";

function image(file: Attachment) {
  return `data:${file.mime};base64,${file.data}`;
}
export function Previews({
  chatId,
  AttachmentPreview,
  files,
  remove,
  busy,
}: {
  chatId: string;
  AttachmentPreview?: ComposerContext["AttachmentPreview"];
  files: Attachment[];
  remove: (index: number) => void;
  busy: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [selected, preview] = useState<Attachment>();
  if (!files.length) return null;
  const close = () => preview(undefined);
  return (
    <>
      <ul
        className="[scrollbar-width:none] -mt-1 mb-0 flex max-w-full list-none gap-2 overflow-x-auto overscroll-contain px-2 pt-2 pb-1"
        aria-label={tr("Attachments")}
      >
        {files.map((file, index) => (
          <li className="relative shrink-0" key={`${index}:${file.name}`}>
            <button
              type="button"
              aria-label={`Preview ${file.name}`}
              title={file.name}
              onClick={() => preview(file)}
              className="relative grid size-14 place-items-center overflow-hidden rounded-lg border border-foreground/10 bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {file.mime === "text/plain" ? (
                <FileText
                  className="mb-2 size-5 text-muted-foreground"
                  aria-hidden
                />
              ) : (
                <img
                  alt=""
                  src={image(file)}
                  draggable={false}
                  className="size-full object-cover object-top outline -outline-offset-1 outline-black/10 dark:outline-white/10"
                />
              )}
              <span className="absolute bottom-px left-px rounded-full bg-black/70 px-1 text-[10px] leading-3.5 text-white">
                #{index + 1}
              </span>
            </button>
            <button
              type="button"
              disabled={busy}
              className="absolute -top-2 -right-2 grid size-6 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring after:absolute after:-inset-1"
              aria-label={`Remove ${file.name}`}
              onClick={() => remove(index)}
            >
              <span className="grid size-4.5 place-items-center rounded-full border border-foreground/10 bg-background text-muted-foreground hover:text-foreground">
                <X className="size-3" aria-hidden />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {selected &&
        (AttachmentPreview ? (
          <AttachmentPreview file={selected} chatId={chatId} close={close} />
        ) : (
          <FallbackPreview file={selected} close={close} />
        ))}
    </>
  );
}

// Older or alternative chat views can still mount a standalone composer.
function FallbackPreview({ file, close }: { file: Attachment; close(): void }) {
  const { t: tr } = useI18n("ui");
  const swipe = useSwipeDown(file.mime === "text/plain" ? undefined : close);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        {...swipe}
        className="max-h-[90dvh] min-w-0 max-w-[min(94vw,72rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] gap-3 sm:max-w-[min(94vw,72rem)]"
      >
        <DialogTitle className="truncate pr-8">{file.name}</DialogTitle>
        <span className="text-[12px] text-dim">
          {file.mime} · {Math.ceil(size(file) / 1024)} {tr("KB")}
        </span>
        {file.mime === "text/plain" ? (
          <pre className="m-0 min-w-0 overflow-auto overscroll-contain rounded-lg bg-foreground/5 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {contents(file)}
          </pre>
        ) : (
          <img
            alt={file.name}
            src={image(file)}
            draggable={false}
            className="mx-auto max-h-[75dvh] max-w-full touch-pinch-zoom select-none object-contain"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
