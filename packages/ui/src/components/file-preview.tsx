import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

export function FilePreview({
  name,
  closeLabel,
  image,
  text,
  children,
  className,
}: {
  name: string;
  closeLabel: string;
  image?: string;
  text?: Uint8Array;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Dialog>
      <DialogTrigger
        type="button"
        className={className}
        title={name}
        aria-label={name}
      >
        {children}
      </DialogTrigger>
      <DialogContent
        closeLabel={closeLabel}
        className="max-h-[90dvh] max-w-[min(94vw,72rem)] grid-rows-[auto_minmax(0,1fr)] gap-3 sm:max-w-[min(94vw,72rem)]"
      >
        <DialogTitle dir="auto" className="truncate pr-9 text-sm font-medium">
          {name}
        </DialogTitle>
        <DialogDescription className="sr-only">{name}</DialogDescription>
        {image ? (
          <img
            className="mx-auto max-h-[75dvh] max-w-full object-contain"
            src={image}
            alt={name}
          />
        ) : (
          <TextPreview bytes={text} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TextPreview({ bytes }: { bytes?: Uint8Array }) {
  return (
    <pre
      dir="auto"
      className="min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg bg-foreground/5 p-3 text-xs leading-relaxed"
    >
      {new TextDecoder().decode(bytes)}
    </pre>
  );
}
