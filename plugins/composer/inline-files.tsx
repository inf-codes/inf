import fileText from "@iconify-icons/ph/file-text";
import picture from "@iconify-icons/ph/image";
import { TargetIcon } from "@inf.codes/plugin-inf-control/agent-mention";
import { Icon, useI18n } from "@inf.codes/ui-runtime";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { type Attachment, caption } from "./files";
import type { Mention } from "./mentions";

function markers(text: string, attachments: Attachment[]) {
  const tokens = [];
  for (const match of text.matchAll(/\[(?:File|Image) #(\d{1,2})\]/g)) {
    const index = Number(match[1]) - 1;
    const file = attachments[index];
    if (file && caption(file, index + 1) === match[0])
      tokens.push({
        start: match.index,
        end: match.index + match[0].length,
        index,
        file,
      });
  }
  return tokens;
}

type Direction = "backward" | "forward";

// Keep the text, actual bytes and subsequent marker numbers in sync. Text
// that looks like a marker without an associated attachment is ordinary prose.
export function deleteInline(
  text: string,
  attachments: Attachment[],
  start: number,
  end: number,
  direction: Direction,
  mentions: Mention[] = [],
) {
  const tokens = markers(text, attachments);
  const hits = [...tokens, ...mentions].filter((token) => {
    if (start !== end) return token.start < end && token.end > start;
    if (direction === "forward")
      return token.start <= start && start < token.end;
    return (
      token.start < start &&
      (start <= token.end ||
        (start === token.end + 1 && text[token.end] === " "))
    );
  });
  if (!hits.length) return;
  const from = Math.min(start, ...hits.map((t) => t.start));
  const to = Math.max(end, ...hits.map((t) => t.end));
  const removed = new Set(hits.flatMap((t) => ("index" in t ? [t.index] : [])));
  const kept = attachments.filter((_, n) => !removed.has(n));
  let next = "",
    offset = 0;
  let caret = 0;
  // Remove all references to the deleted payload, retaining literal text
  // outside the selection and reindexing every other marker in one pass.
  function append(until: number) {
    if (offset <= from) {
      next += text.slice(offset, Math.min(until, from));
      caret = next.length;
    }
    if (until > to) next += text.slice(Math.max(offset, to), until);
    offset = until;
  }
  for (const token of tokens) {
    append(token.start);
    if (!removed.has(token.index))
      next += caption(token.file, kept.indexOf(token.file) + 1);
    offset = token.end;
  }
  append(text.length);
  return { text: next, attachments: kept, caret };
}

// Keep file order consistent with the positions in the text, including
// pasting over a selection. Pasted prose may contain duplicate references.
// In that case preserve all original indexes and append the new payloads.
export function insertInline(
  draft: { text: string; attachments: Attachment[] },
  start: number,
  end: number,
  added: Attachment[],
) {
  const removed =
    start === end
      ? undefined
      : deleteInline(draft.text, draft.attachments, start, end, "forward");
  const text = removed?.text ?? draft.text;
  const files = removed?.attachments ?? draft.attachments;
  const tokens = markers(text, files);
  const inside = tokens.find((t) => t.start < start && start < t.end);
  const from = removed?.caret ?? inside?.end ?? start;
  const to = removed?.caret ?? inside?.end ?? end;
  const ordered =
    tokens.length === files.length &&
    tokens.every((token, i) => token.index === i);
  const position = ordered
    ? tokens.filter((t) => t.end <= from).length
    : files.length;
  const attachments = [
    ...files.slice(0, position),
    ...added,
    ...files.slice(position),
  ];
  const prefix = text.slice(0, from);
  const refs = added
    .map((file, i) => caption(file, position + i + 1))
    .join(" ");
  const inserted = `${prefix}${/\S$/.test(prefix) ? " " : ""}${refs} `;
  let suffix = text.slice(to);
  if (ordered)
    for (const token of tokens.slice(position).reverse()) {
      suffix =
        suffix.slice(0, token.start - to) +
        caption(token.file, token.index + added.length + 1) +
        suffix.slice(token.end - to);
    }
  return { text: inserted + suffix, attachments, caret: inserted.length };
}

type Props = {
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  attachments: Attachment[];
  mentions?: Mention[];
};

function FileLabel({ file, index }: { file: Attachment; index: number }) {
  const { t: tr } = useI18n("ui");
  const image = file.mime !== "text/plain";
  return (
    <>
      <Icon size={11} glyph={image ? picture : fileText} />
      {image ? tr("Image") : tr("File")}{" "}
      <span className="before:content-['#']">{index + 1}</span>
    </>
  );
}

// While dictating there is no native selection or caret to mirror.
export function VoiceDraft({
  text,
  attachments,
  mentions = [],
}: Omit<Props, "input">) {
  let offset = 0;
  const tokens = [...markers(text, attachments), ...mentions].sort(
    (a, b) => a.start - b.start,
  );
  const content = tokens.map((token) => {
    const { start, end } = token;
    const prefix = text.slice(offset, start);
    offset = end;
    return (
      <span key={start}>
        {prefix}
        {"target" in token ? (
          <span className="inline-flex h-5 items-center gap-1 rounded-[5px] bg-muted px-1 align-middle text-[0.89em] font-medium">
            <TargetIcon target={token.target} />
            {token.target.kind === "computer"
              ? text.slice(start + 1, end).replaceAll("-", " ")
              : text.slice(start + 1, end)}
          </span>
        ) : (
          <span
            title={token.file.name}
            className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/10 bg-muted px-1.5 align-middle text-[11px] leading-4 whitespace-nowrap text-muted-foreground"
          >
            <FileLabel file={token.file} index={token.index} />
          </span>
        )}
      </span>
    );
  });
  return (
    <>
      {content}
      {text.slice(offset)}
    </>
  );
}

// The real textarea owns the value, clipboard, accessibility tree and IME.
// Cover only an intact, single-line marker. Show the underlying native text
// when selected, while editing inside it, or if wrapping splits the token.
export function InlineFiles({
  input,
  text,
  attachments,
  mentions = [],
}: Props) {
  const mirror = useRef<HTMLDivElement>(null);
  const tokens = [...markers(text, attachments), ...mentions].sort(
    (a, b) => a.start - b.start,
  );
  useLayoutEffect(() => {
    const field = input.current,
      root = mirror.current;
    if (!field || !root) return;
    const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-start]"));
    const scroll = () => {
      root.scrollTop = field.scrollTop;
      root.scrollLeft = field.scrollLeft;
    };
    function select() {
      if (!field) return;
      for (const row of rows) {
        const selected =
          document.activeElement === field &&
          field.selectionStart < Number(row.dataset.end) &&
          field.selectionEnd > Number(row.dataset.start);
        const chip = row.firstElementChild as HTMLElement;
        chip.style.visibility =
          selected || row.getClientRects().length !== 1 ? "hidden" : "visible";
      }
    }
    function layout() {
      if (!field || !root) return;
      const style = getComputedStyle(field);
      root.style.width = `${field.clientWidth}px`;
      for (const property of [
        "padding",
        "font-family",
        "font-weight",
        "font-size",
        "font-style",
        "font-kerning",
        "line-height",
        "letter-spacing",
        "white-space",
        "word-break",
        "overflow-wrap",
        "tab-size",
        "direction",
        "text-align",
        "text-transform",
        "text-indent",
      ])
        root.style.setProperty(property, style.getPropertyValue(property));
      select();
      scroll();
    }
    const observer = new ResizeObserver(layout);
    observer.observe(field);
    layout();
    field.addEventListener("scroll", scroll);
    field.addEventListener("blur", select);
    document.addEventListener("selectionchange", select);
    return () => {
      observer.disconnect();
      field.removeEventListener("scroll", scroll);
      field.removeEventListener("blur", select);
      document.removeEventListener("selectionchange", select);
    };
  });
  if (!tokens.length) return null;
  let offset = 0;
  return (
    <div
      ref={mirror}
      aria-hidden="true"
      className="pointer-events-none invisible absolute inset-0 overflow-hidden select-none forced-colors:hidden"
    >
      {tokens.map((token) => {
        const { start, end } = token;
        const prefix = text.slice(offset, start);
        offset = end;
        if ("target" in token) {
          const handle = text.slice(start + 1, end);
          const label =
            token.target.kind === "computer"
              ? handle.replaceAll("-", " ")
              : handle;
          return (
            <span key={start}>
              {prefix}
              <span data-start={start} data-end={end} className="relative">
                {text.slice(start, end)}
                <span
                  data-inline-mention={token.target.kind}
                  className="absolute inset-x-0 top-1/2 flex h-5 -translate-y-1/2 items-center justify-center gap-0.5 rounded-[5px] bg-muted text-[0.89em] leading-5 font-medium whitespace-nowrap text-foreground ring-1 ring-muted [&_svg]:size-[1em] [&_svg]:shrink-0"
                >
                  <TargetIcon target={token.target} />
                  <span>{label}</span>
                </span>
              </span>
            </span>
          );
        }
        const { file, index } = token;
        return (
          <span key={start}>
            {prefix}
            <span data-start={start} data-end={end} className="relative">
              {text.slice(start, end)}
              <span
                data-inline-file={file.name}
                data-prompt-token={index + 1}
                className="absolute inset-x-0 top-1/2 flex h-5 -translate-y-1/2 items-center justify-center gap-0.5 overflow-hidden rounded-full border border-foreground/10 bg-muted text-[11px] leading-4 whitespace-nowrap text-muted-foreground ring-2 ring-card"
              >
                <FileLabel file={file} index={index} />
              </span>
            </span>
          </span>
        );
      })}
      {text.slice(offset)}
      {"\u200b"}
    </div>
  );
}
