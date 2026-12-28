import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import {
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Expand,
  FileText,
  RotateCw,
  X,
} from "@inf.codes/ui/components/icons";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useDisclosure } from "../chat-renderer/disclosure";
import { useReplyBlock } from "../chat-renderer/response";
import { HtmlFrame } from "./html-frame";

const button = "text-muted-foreground pointer-coarse:size-10";

// Files reached through a dialog are not blocks in the parent reply.
const InDialog = createContext(false);

export function usePreviewDisclosure(kind: "html" | "markdown") {
  const block = useReplyBlock();
  const nested = useContext(InDialog);
  return useDisclosure(
    block && !nested ? `${kind}:${block.offset}` : undefined,
  );
}

export function Expanded({
  title,
  children,
  trigger,
}: {
  title: string;
  children: ReactNode;
  trigger?: ReactNode;
}) {
  const { t } = useTranslation("inline-vis");
  return (
    <Dialog>
      <DialogTrigger
        render={
          trigger ? (
            <Button
              variant="link"
              className="inline h-auto max-w-full p-0 text-[inherit] whitespace-normal underline"
            />
          ) : (
            <Button
              size="icon-sm"
              variant="ghost"
              className={button}
              aria-label={t("open")}
              title={t("open")}
            />
          )
        }
      >
        {trigger ?? <Expand />}
      </DialogTrigger>
      <DialogContent
        closeLabel={t("close")}
        className="max-h-[92dvh] max-w-[min(95vw,72rem)] grid-rows-[auto_minmax(0,1fr)] gap-3 sm:max-w-[min(95vw,72rem)]"
      >
        <DialogTitle dir="auto" className="truncate pr-9 text-sm font-medium">
          {title}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {t("preview")}
        </DialogDescription>
        <div className="min-w-0 overflow-auto overscroll-contain text-(length:--text-ui)">
          <InDialog value={true}>{children}</InDialog>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Refresh({ refresh }: { refresh?: () => void }) {
  const { t } = useTranslation("inline-vis");
  return refresh ? (
    <Button
      size="icon-sm"
      variant="ghost"
      className={button}
      onClick={refresh}
      title={t("refresh")}
      aria-label={t("refresh")}
    >
      <RotateCw />
    </Button>
  ) : null;
}

export function HtmlPreview({
  html,
  source,
  title,
  limit,
  refresh,
}: {
  html: string;
  source: ReactNode;
  title?: string;
  limit?: number;
  refresh?: () => void;
}) {
  const { t } = useTranslation("inline-vis");
  const { open: shown, onOpenChange: show } = usePreviewDisclosure("html");
  const label = t(shown ? "hideSource" : "showSource");
  const name = title ?? t("preview");
  return (
    <div data-slot="inline-vis" className="ui-card my-3 overflow-hidden">
      <div className="flex items-center gap-1 border-b py-1.5 pr-2 pl-3 text-xs text-muted-foreground">
        <ChartNoAxesCombined
          className="mr-1 size-4 shrink-0"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate" title={title}>
          {name}
        </span>
        <Refresh refresh={refresh} />
        <Button
          size="icon-sm"
          variant="ghost"
          className={button}
          aria-label={label}
          title={label}
          aria-expanded={shown}
          onClick={() => show(!shown)}
        >
          <CodeXml />
        </Button>
        <Expanded title={name}>
          <HtmlFrame html={html} title={title} />
        </Expanded>
      </div>
      <HtmlFrame html={html} title={title} limit={limit} />
      {shown && source}
    </div>
  );
}

function CopyDocument({ text }: { text: string }) {
  const { t } = useTranslation("inline-vis");
  const [state, setState] = useState<"copy" | "copied" | "copyError">("copy");
  useEffect(() => {
    if (state === "copy") return;
    const timeout = setTimeout(() => setState("copy"), 2000);
    return () => clearTimeout(timeout);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("copyError");
    }
  }
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      className={button}
      onClick={copy}
      aria-label={t(state)}
      title={t(state)}
    >
      {state === "copy" ? <Copy /> : state === "copied" ? <Check /> : <X />}
    </Button>
  );
}

export function MarkdownPreview({
  file,
  text,
  limit = 256,
  children,
  refresh,
  expanded,
  onExpand,
}: {
  file: string;
  text: string;
  limit?: number;
  children: ReactNode;
  refresh?: () => void;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
}) {
  const { t } = useTranslation("inline-vis");
  const content = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setLong(element.scrollHeight > limit + 64);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [limit]);
  const folder = file.slice(0, file.lastIndexOf("/") + 1);
  const collapsed = long && !expanded;
  return (
    <section
      data-slot="inline-vis-document"
      className="ui-card my-3 overflow-hidden"
    >
      <div className="flex items-center gap-1 border-b py-1.5 pr-2 pl-3">
        <FileText
          className="mr-1 size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 leading-snug" title={file}>
          <div className="truncate font-medium">
            {file.slice(folder.length)}
          </div>
          {folder && (
            <div className="truncate text-xs text-muted-foreground">
              {folder}
            </div>
          )}
        </div>
        <Refresh refresh={refresh} />
        <CopyDocument text={text} />
        <Expanded title={file}>{children}</Expanded>
      </div>
      <div
        className="relative overflow-clip"
        style={{ maxHeight: collapsed ? limit : undefined }}
        onFocusCapture={(event) => {
          if (
            collapsed &&
            event.target.getBoundingClientRect().bottom >
              event.currentTarget.getBoundingClientRect().bottom
          )
            onExpand(true);
        }}
      >
        <div ref={content} className="p-4">
          {children}
        </div>
        {collapsed && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-card" />
        )}
      </div>
      {long && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          className="w-full rounded-none text-xs text-muted-foreground pointer-coarse:min-h-10"
          onClick={() => onExpand(!expanded)}
        >
          {expanded ? <ChevronUp /> : <ChevronDown />}
          {t(expanded ? "collapse" : "expand")}
        </Button>
      )}
    </section>
  );
}
