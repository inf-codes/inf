import { Button } from "@inf.codes/ui/components/button";
import {
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Eye,
  RefreshCw,
} from "@inf.codes/ui/components/icons";
import {
  type ChatSelectionActions,
  chatSelectionSlot,
  defineView,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type DocumentSource,
  type Format,
  parsePreview,
  previewText,
} from "./contract";
import { frameDocument, previewBody, readTheme } from "./frame";

const id = "inf.inline-vis";

function watchTheme(refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.head, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  return () => observer.disconnect();
}

function Action({
  label,
  press,
  children,
}: {
  label: string;
  press(): void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="size-10 pointer-fine:size-7"
      title={label}
      aria-label={label}
      onClick={press}
    >
      {children}
    </Button>
  );
}

function CopySource({ text }: { text: string }) {
  const { t: tr } = useI18n("ui");
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timeout = setTimeout(() => setStatus(""), 2400);
    return () => clearTimeout(timeout);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed");
    }
  }
  return (
    <>
      {status && (
        <span role="status" className="text-xs">
          {status}
        </span>
      )}
      <Action label={tr("Copy source")} press={copy}>
        {status === "Copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
      </Action>
    </>
  );
}

function Page({
  content,
  format,
  file,
  height,
  refresh,
}: DocumentSource & {
  file?: string;
  height?: number;
  refresh?(): void;
}) {
  const { t: tr } = useI18n("ui");
  const [source, showSource] = useState(false);
  const [expanded, expand] = useState(false);
  const theme = useSyncExternalStore(watchTheme, readTheme);
  const body = useMemo(() => {
    try {
      return previewBody({ format, content });
    } catch {
      return "";
    }
  }, [format, content]);
  const report = format === "markdown";
  const title = file ?? "Inline HTML preview";
  const size = height ?? (report ? 256 : 320);
  const pixels = expanded ? Math.max(size, 800) : size;
  return (
    <section
      className="min-w-0 max-w-full overflow-hidden rounded-xl border border-border bg-background"
      aria-label={title}
    >
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border bg-muted/40 py-0.5 pr-1 pl-3 text-xs text-muted-foreground">
        <bdi
          className="mr-auto min-w-0 flex-1 truncate font-medium"
          title={title}
        >
          {file ?? "HTML"}
        </bdi>
        {refresh && (
          <Action label={tr("Reload file")} press={refresh}>
            <RefreshCw aria-hidden />
          </Action>
        )}
        <CopySource text={content} />
        <Action
          label={source ? tr("Show preview") : tr("Show source")}
          press={() => showSource(!source)}
        >
          {source ? <Eye aria-hidden /> : <CodeXml aria-hidden />}
        </Action>
        {size < 800 && (
          <Action
            label={expanded ? tr("Collapse preview") : tr("Expand preview")}
            press={() => expand(!expanded)}
          >
            {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
          </Action>
        )}
      </div>
      {source ? (
        <pre
          className="m-0 overflow-auto p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
          style={{ maxHeight: pixels }}
        >
          <code>{content}</code>
        </pre>
      ) : body.trim() ? (
        <iframe
          title={title}
          className="block w-full border-0"
          height={pixels}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={frameDocument(body, theme, report)}
        />
      ) : (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          {content.trim()
            ? tr(
                "No safe preview available. Choose Show source to inspect the text.",
              )
            : tr("This file is empty.")}
        </p>
      )}
    </section>
  );
}

function WorkspacePage({
  chatId,
  file,
  format,
  height,
}: {
  chatId: string;
  file: string;
  format: Format;
  height?: number;
}) {
  const { t: tr } = useI18n("ui");
  const { query } = useCore();
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<DocumentSource | "error">();
  useEffect(() => {
    let current = true;
    query<DocumentSource>("plugin.call", {
      plugin: id,
      method: "preview",
      params: { chatId, file },
    }).then(
      (value) => {
        if (current)
          setResult(
            value?.format === format && previewText(value.content)
              ? value
              : "error",
          );
      },
      () => {
        if (current) setResult("error");
      },
    );
    return () => {
      current = false;
    };
  }, [query, chatId, file, format, attempt]);

  function refresh() {
    setResult(undefined);
    retry((value) => value + 1);
  }
  if (result === "error")
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        <span className="min-w-0 flex-1 wrap-anywhere">
          {tr("Could not read")} <bdi>{file}</bdi>
          {tr(
            ". Check the workspace path, access and file size (UTF-8, up to 128 KiB).",
          )}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={refresh}>
          {tr("Retry")}
        </Button>
      </div>
    );
  if (!result)
    return (
      <p role="status" className="text-sm text-muted-foreground wrap-anywhere">
        {tr("Loading")} <bdi>{file}</bdi>…
      </p>
    );
  return (
    <Page
      content={result.content}
      format={format}
      file={file}
      height={height}
      refresh={refresh}
    />
  );
}

type Context = {
  preview?: {
    tag: string;
    data: unknown;
    chatId: string;
    turnId: string;
    archived?: boolean;
  };
};

const skill = `$${id}:inline-vis`;

function ExternalChart({
  source,
  chatId,
}: {
  source: string;
  chatId?: string;
}) {
  const { t: tr } = useI18n("ui");
  const [failed, setFailed] = useState(false);
  function redraw() {
    // Never open the path or send its contents back to a provider.
    const text = `${skill}\n\nRedraw the previous chart inline using the data already in this chat. Keep the original language.`;
    const event = new CustomEvent("inf:compose", {
      cancelable: true,
      detail: { chatId, text },
    });
    setFailed(window.dispatchEvent(event));
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-3 text-sm">
      <ChartNoAxesCombined
        className="size-4 text-muted-foreground"
        aria-hidden
      />
      <details className="min-w-36 flex-1">
        <summary className="cursor-pointer">
          {tr("This chart uses another viewer")}
        </summary>
        <pre className="mt-2 text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {source}
        </pre>
      </details>
      {chatId && (
        <Button type="button" size="sm" variant="outline" onClick={redraw}>
          {tr("Redraw in chat")}
        </Button>
      )}
      {failed && (
        <p role="alert" className="w-full text-xs text-danger">
          {tr("Couldn’t add the request to the draft.")}
        </p>
      )}
    </div>
  );
}

function InlineVis({ preview }: Context) {
  const { t: tr } = useI18n("ui");
  const { state, selected } = useCore();
  if (!preview || (preview.tag !== "INLINE_VIS" && preview.tag !== "VISUALIZE"))
    return null;
  const plugin = state?.plugins.find(
    (item) => item.id === id && item.enabled !== false,
  );
  if (!state || !plugin) return null;
  const { data, chatId, turnId } = preview;
  if (preview.tag === "VISUALIZE") {
    if (
      !data ||
      typeof data !== "object" ||
      !("external" in data) ||
      typeof data.external !== "string"
    )
      return null;
    const writable =
      !preview.archived &&
      plugin.skills?.some((item) => item.name === "inline-vis") &&
      !state.turns.some(
        (turn) => turn.chatId === chatId && turn.status === "waiting_for_input",
      );
    return (
      <ExternalChart
        source={data.external}
        chatId={writable ? chatId : undefined}
      />
    );
  }
  if (
    data &&
    typeof data === "object" &&
    "writing" in data &&
    data.writing === true
  )
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {tr("Writing visualization…")}
      </p>
    );
  const request = parsePreview(data);
  if (request.kind === "error")
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {request.message}
      </p>
    );
  if (request.kind === "inline")
    return <Page format="html" content={request.html} />;
  if (!chatId || !turnId) return null;
  return (
    <WorkspacePage
      key={JSON.stringify([
        selected,
        state.identity.nodeId,
        chatId,
        turnId,
        request.file,
      ])}
      chatId={chatId}
      file={request.file}
      format={request.format}
      height={request.height}
    />
  );
}

function Visualize({
  canCompose,
  quotation,
  insertText,
}: ChatSelectionActions) {
  const { t: tr } = useI18n("ui");
  const { state } = useCore();
  if (
    !canCompose ||
    !state?.plugins.some(
      (plugin) =>
        plugin.id === id &&
        plugin.enabled !== false &&
        plugin.skills?.some((skill) => skill.name === "inline-vis"),
    )
  )
    return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="pointer-coarse:h-10 max-[365px]:[&>[aria-hidden]]:hidden!"
      onClick={() => insertText(`${skill}\n\n${quotation}`)}
    >
      <ChartNoAxesCombined aria-hidden />
      {tr("Visualize")}
    </Button>
  );
}

export default defineView((ui) => {
  ui.slots.add<Context>("chat.widgets/v1", InlineVis);
  // Keep the 1.0 slot set on hosts that predate text selection.
  if (chatSelectionSlot)
    ui.slots.add<ChatSelectionActions>(chatSelectionSlot, Visualize);
});
