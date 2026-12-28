import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import { CodeBlock } from "@inf.codes/ui/agents/code-block";
import { Button } from "@inf.codes/ui/components/button";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { RotateCw } from "@inf.codes/ui/components/icons";
import { useContext, useState } from "react";
import { useVisibleDownload } from "../chat-renderer/attachments";
import { ReplyIdentity } from "../chat-renderer/response";
import { encodeChunk } from "../chats/attachments";
import { useChatComposer } from "../chats/model";
import { embedAssets, mediaType, relativePath } from "./assets";
import { decode, maxAssets, previewReader, type Target } from "./preview";
import { Expanded, HtmlPreview, MarkdownPreview } from "./views";

type Location = {
  dispatch: Dispatch;
  nodeId: string;
  id: string;
  online: boolean;
  target: Target;
};
type Preview = { text: string; html?: string; sha256: string };
type Budget = { bytes: number; count: number };
const recent = new WeakMap<Dispatch, Map<string, Preview>>();
const expanded = new Set<string>();

function LocalImage({
  location,
  path,
  alt,
  budget,
}: {
  location: Location;
  path: string;
  alt: string;
  budget: Budget;
}) {
  const { dispatch, nodeId, id, online, target } = location;
  const { ref, content } = useVisibleDownload<HTMLSpanElement, string>(
    dispatch,
    online,
    async (signal) => {
      if (!budget.count || !budget.bytes) throw Error("Image limit");
      budget.count--;
      const { bytes } = await previewReader(
        dispatch,
        nodeId,
        id,
        target,
        signal,
      )(path, budget.bytes);
      budget.bytes -= bytes.length;
      return `data:${mediaType(path)};base64,${encodeChunk(bytes)}`;
    },
  );
  return (
    <span ref={ref}>
      {content ? (
        <img
          className="max-w-full rounded-lg outline -outline-offset-1 outline-black/10 dark:outline-white/10"
          alt={alt}
          src={content}
        />
      ) : (
        alt || path
      )}
    </span>
  );
}

function Document({ location, text }: { location: Location; text: string }) {
  const [budget] = useState<Budget>(() => ({ bytes: maxAssets, count: 64 }));
  const { target } = location;
  return (
    <ChatResponse
      text={text}
      renderRelative={(href, label, image) => {
        const path = relativePath(target.file, href);
        if (!path) return label;
        if (mediaType(path)?.startsWith("image/")) {
          const element = (
            <LocalImage
              key={path}
              path={path}
              alt={typeof label === "string" ? label : path}
              budget={budget}
              location={location}
            />
          );
          return image ? (
            element
          ) : (
            <Expanded title={path} trigger={label}>
              {element}
            </Expanded>
          );
        }
        if (image || !/\.(?:html?|md|markdown)$/i.test(path)) return label;
        return (
          <Expanded title={path} trigger={label}>
            <FileBlock
              dispatch={location.dispatch}
              target={{ source: target.source, file: path }}
            />
          </Expanded>
        );
      }}
    />
  );
}

function FileContent({
  location,
  identity,
  refresh,
}: {
  location: Location;
  identity: string;
  refresh: () => void;
}) {
  const { t } = useTranslation("inline-vis");
  const { dispatch, nodeId, id, target, online } = location;
  const { file, height } = target;
  const [open, setOpen] = useState(() => expanded.has(identity));
  const [cached] = useState(() => recent.get(dispatch)?.get(identity));
  const { ref, content, failed, retry } = useVisibleDownload<
    HTMLDivElement,
    Preview | null
  >(dispatch, online, async (signal) => {
    const read = previewReader(dispatch, nodeId, id, target, signal);
    try {
      const { bytes, sha256 } = await read();
      const text = decode(bytes);
      const html = /\.html?$/i.test(file)
        ? await embedAssets(text, file, read)
        : undefined;
      signal.throwIfAborted();
      const value = { text, html, sha256 };
      const cache = recent.get(dispatch) ?? new Map<string, Preview>();
      recent.set(dispatch, cache);
      cache.delete(identity);
      if (text.length + (html?.length ?? 0) <= 2 * 1024 * 1024)
        cache.set(identity, value);
      if (cache.size > 8) cache.delete(cache.keys().next().value as string);
      return value;
    } catch (reason) {
      if (
        signal.aborted ||
        (reason !== "unavailable" && reason !== "invalid_payload")
      )
        throw reason;
      recent.get(dispatch)?.delete(identity);
      return null;
    }
  });
  const data = content === undefined ? cached : content;
  const unavailable = !online || failed || content === null;
  const reload = online ? refresh : undefined;
  return (
    <div ref={ref} className="my-3 min-w-0">
      {data && !data.text.trim() ? (
        <p className="text-muted-foreground">
          {file} · {t("empty")}
        </p>
      ) : data?.html !== undefined ? (
        <HtmlPreview
          key={data.sha256}
          title={file}
          html={data.html}
          limit={height}
          refresh={reload}
          source={
            data.text.length < 64000 ? (
              <CodeBlock
                code={data.text}
                filename={file}
                language="html"
                maxHeight={440}
              />
            ) : (
              <pre className="max-h-96 overflow-auto text-xs">{data.text}</pre>
            )
          }
        />
      ) : data ? (
        <MarkdownPreview
          file={file}
          text={data.text}
          limit={height}
          refresh={reload}
          expanded={open}
          onExpand={(next) => {
            setOpen(next);
            if (next) expanded.add(identity);
            else expanded.delete(identity);
            if (expanded.size > 200)
              expanded.delete(expanded.keys().next().value as string);
          }}
        >
          <Document key={data.sha256} location={location} text={data.text} />
        </MarkdownPreview>
      ) : unavailable ? (
        <div
          role="alert"
          className="flex items-center gap-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 truncate" title={file}>
            {file} · {t(online ? "failed" : "offline")}
          </span>
          {online && (
            <Button
              variant="outline"
              size="sm"
              onClick={failed ? retry : refresh}
            >
              <RotateCw />
              {t("retry")}
            </Button>
          )}
        </div>
      ) : (
        <div role="status" className="min-h-20 text-xs text-muted-foreground">
          {t("loading")}
        </div>
      )}
    </div>
  );
}

export function FileBlock({
  dispatch,
  target,
}: {
  dispatch: Dispatch;
  target: Target;
}) {
  const { nodeId, id, online } = useChatComposer();
  const replyId = useContext(ReplyIdentity);
  const [revision, update] = useState(0);
  if (!id) return null;
  const identity = JSON.stringify([
    nodeId,
    id,
    replyId,
    target.source,
    target.file,
  ]);
  return (
    <FileContent
      key={`${identity}-${revision}`}
      identity={identity}
      location={{ dispatch, nodeId, id, online, target }}
      refresh={() => update((value) => value + 1)}
    />
  );
}
