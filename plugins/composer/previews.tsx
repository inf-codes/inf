import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { FileText, X } from "@inf.codes/ui/components/icons";
import { useState } from "react";
import { type Attachment, contents, size } from "./files";

function image(file: Attachment) {
  return `data:${file.mime};base64,${file.data}`;
}
export function Previews({
  files,
  remove,
  busy,
}: {
  files: Attachment[];
  remove: (index: number) => void;
  busy: boolean;
}) {
  const [selected, preview] = useState<Attachment>();
  if (!files.length) return null;
  return (
    <>
      <ul
        className="[scrollbar-width:none] -mt-1 mb-0 flex max-w-full list-none gap-2 overflow-x-auto overscroll-contain px-2 pt-2 pb-1"
        aria-label="Attachments"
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
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) preview(undefined);
        }}
      >
        <DialogContent className="max-h-[90dvh] min-w-0 max-w-[min(94vw,72rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] gap-3 sm:max-w-[min(94vw,72rem)]">
          <DialogTitle className="truncate pr-8">{selected?.name}</DialogTitle>
          {selected && (
            <>
              <span className="text-[12px] text-dim">
                {selected.mime} · {Math.ceil(size(selected) / 1024)} KB
              </span>
              {selected.mime === "text/plain" ? (
                <pre className="m-0 min-w-0 overflow-auto overscroll-contain rounded-lg bg-foreground/5 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
                  {contents(selected)}
                </pre>
              ) : (
                <img
                  alt={selected.name}
                  src={image(selected)}
                  className="mx-auto max-h-[75dvh] max-w-full object-contain"
                />
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
