"use client";

// beui.dev/components/agents/file-diff

import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  FileCode2,
  LoaderCircle,
} from "../../../components/icons";
import { useReducedMotion } from "../../../hooks/use-reduced-motion";
import { cn } from "../../../lib/utils";
import { EASE_OUT, SPRING_PRESS, SPRING_SWAP } from "../../lib/ease";
import { useCopy } from "../../lib/hooks/use-copy";
import { useStatusOpen } from "../../lib/hooks/use-status-open";
import { formatNumber, useLocale, useMessages } from "../../lib/i18n";
import { Tooltip } from "../motion/tooltip";
import {
  type AgentCodeLanguage,
  AgentCodeLine,
  useAgentCodeTokens,
} from "./agent-code";
import { AgentDisclosure } from "./agent-disclosure";
import { IconSwap } from "./icon-swap";
import {
  type FileDiffLine,
  parseDiff,
  sourceLanguage,
  structuredDiff,
} from "./unified-diff";

export {
  type FileDiffLine,
  type FileDiffLineType,
  firstDiffFile,
  parseDiff,
  sourceFilename,
  sourceLanguage,
} from "./unified-diff";

const DIFFSTAT_BLOCKS = 5;

// A streamed line settles quickly: lines can arrive many times a second.
const LINE_IN = { duration: 0.18, ease: EASE_OUT } as const;

export type FileDiffStatus = "streaming" | "complete";

/** English defaults. Override per instance with `labels`, or app-wide with `LocaleProvider`. */
export const fileDiffMessages = {
  applying: "Applying changes",
  applied: "Changes applied",
  changes: "File changes",
  added: "Lines added {count}",
  removed: "Lines removed {count}",
  copy: "Copy diff",
  copied: "Copied",
};

export type FileDiffMessages = typeof fileDiffMessages;

export type FileDiffProps = (
  | { patch: string; lines?: never }
  | { patch?: never; lines: FileDiffLine[] }
) & {
  /** Optional display label. Unified patches can supply a file name. */
  file?: ReactNode;
  /** "streaming" while lines arrive, "complete" once the edit lands. Default: "streaming" */
  status?: FileDiffStatus;
  /** Whether the diff is expanded, for controlled use. */
  open?: boolean;
  /** Whether the diff starts expanded when uncontrolled. Default: false */
  defaultOpen?: boolean;
  /** Called with the new state when the diff expands or collapses. */
  onOpenChange?: (open: boolean) => void;
  /** Fold the diff when status moves from streaming to complete. Default: false */
  collapseOnComplete?: boolean;
  /** Tallest the line viewport grows before it scrolls (px). Default: 220 */
  maxHeight?: number;
  /** Explicit source grammar. Otherwise infer it separately for each file. */
  language?: AgentCodeLanguage;
  /** Text the copy button writes to the clipboard. Shows the button when set. */
  copyText?: string;
  /** Runs instead of the clipboard write when the copy button is pressed. */
  onCopy?: () => void | Promise<void>;
  /** Override any built-in string. */
  labels?: Partial<FileDiffMessages>;
  /** Classes merged onto the root element. */
  className?: string;
};

function ChangeCount({
  value,
  type,
  label,
}: {
  value: number;
  type: "added" | "removed";
  label: string;
}) {
  const { locale } = useLocale();
  if (!value) return null;
  return (
    <span
      className={cn(
        "font-mono text-xs font-medium tabular-nums",
        type === "added" ? "text-(--diff-add)" : "text-(--diff-remove)",
      )}
    >
      <span aria-hidden="true">
        {type === "added" ? "+" : "−"}
        {formatNumber(value, locale)}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * Five blocks split between additions and deletions, so the size and shape
 * of the change reads at a glance. The counts beside it carry the numbers.
 */
function DiffStat({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  const total = additions + deletions;
  if (!total) return null;
  const share = Math.round((additions / total) * DIFFSTAT_BLOCKS);
  // A single deletion in a large patch must still be visible.
  const added =
    additions && deletions
      ? Math.max(1, Math.min(DIFFSTAT_BLOCKS - 1, share))
      : share;
  return (
    <span aria-hidden="true" className="flex shrink-0 gap-0.5">
      {Array.from({ length: DIFFSTAT_BLOCKS }, (_, index) => (
        <span
          key={index}
          className={cn(
            "size-1.5 rounded-[2px] transition-colors duration-200",
            index < added ? "bg-(--diff-add)" : "bg-(--diff-remove)",
          )}
        />
      ))}
    </span>
  );
}

// Each file has independent old and new grammar state. A removed comment or
// string must not change the tokenization of the replacement or the next file.
function SourceLines({
  lines,
  language,
  streaming,
}: {
  lines: FileDiffLine[];
  language: AgentCodeLanguage;
  streaming: boolean;
}) {
  const sources = useMemo(() => {
    const source = (skip: "added" | "removed") =>
      lines
        .map((line) =>
          line.metadata || line.type === skip ? "" : line.content,
        )
        .join("\n");
    return {
      before: lines.some((l) => l.type === "removed") ? source("added") : "",
      after: lines.some((l) => !l.metadata && l.type !== "removed")
        ? source("removed")
        : "",
    };
  }, [lines]);
  const before = useAgentCodeTokens(sources.before, language, streaming);
  const after = useAgentCodeTokens(sources.after, language, streaming);
  const syntax = after ?? before;
  return (
    <div
      style={syntax?.style}
      className={
        syntax &&
        (syntax.dark
          ? "[--diff-add:#66e8a4] [--diff-remove:#ff96a1] [--diff-add-bg:#0b251c] [--diff-remove-bg:#34171f]"
          : "[--diff-add:#075c32] [--diff-remove:#a3162e] [--diff-add-bg:#e3f9e9] [--diff-remove-bg:#ffebeb]")
      }
    >
      <AnimatePresence initial={false}>
        {lines.map((line, index) => {
          const type = line.type ?? "context";
          const source = type === "removed" ? before : after;
          return (
            <motion.div
              key={line.id}
              data-change={type}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={LINE_IN}
              className={cn(
                "grid min-h-5 grid-cols-[2.25rem_2.25rem_1rem_minmax(0,1fr)]",
                type === "added" &&
                  "bg-(--diff-add-bg) shadow-[inset_2px_0_0_var(--diff-add)]",
                type === "removed" &&
                  "bg-(--diff-remove-bg) shadow-[inset_2px_0_0_var(--diff-remove)]",
              )}
            >
              <span
                aria-hidden="true"
                className="select-none pr-2 text-right tabular-nums opacity-70"
              >
                {line.oldLine}
              </span>
              <span
                aria-hidden="true"
                className="select-none pr-2 text-right tabular-nums opacity-70"
              >
                {line.newLine}
              </span>
              <span
                className={cn(
                  "select-none text-center font-semibold",
                  type === "added" && "text-(--diff-add)",
                  type === "removed" && "text-(--diff-remove)",
                )}
              >
                {type === "added" ? "+" : type === "removed" ? "−" : ""}
              </span>
              <AgentCodeLine
                code={line.content}
                tokens={line.metadata ? undefined : source?.tokens[index]}
                className="min-w-0 select-text whitespace-pre px-1.5"
              />
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function FileDiff({
  file,
  patch,
  lines,
  status = "streaming",
  open,
  defaultOpen = false,
  onOpenChange,
  collapseOnComplete = false,
  maxHeight = 220,
  language,
  copyText = patch,
  onCopy,
  labels,
  className,
}: FileDiffProps) {
  const t = useMessages("fileDiff", fileDiffMessages, labels);
  const reduce = useReducedMotion();
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const contentId = `${baseId}-content`;
  const viewportRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { copied, copy: handleCopy } = useCopy({ text: copyText, onCopy });
  const [currentOpen, setOpen] = useStatusOpen({
    status,
    open,
    defaultOpen,
    onOpenChange,
    decide: (previous, next) => {
      if (previous === "streaming" && next === "complete" && collapseOnComplete)
        return false;
      return undefined;
    },
  });
  const streaming = status === "streaming";
  const { additions, deletions, sections, plain } = useMemo(
    () => (lines ? structuredDiff(lines) : parseDiff(patch)),
    [lines, patch],
  );
  const canCopy = Boolean(copyText || onCopy);
  const fileLanguage =
    typeof file === "string" ? sourceLanguage(file) : undefined;
  const title =
    file ??
    (sections.length === 1 ? sections[0].file : undefined) ??
    t("changes");

  useLayoutEffect(() => {
    if (!currentOpen) {
      follow.current = true;
      return;
    }
    const viewport = viewportRef.current;
    if (!viewport || !streaming || (!sections.length && !plain)) return;

    const frame = requestAnimationFrame(() => {
      if (!follow.current || viewport.scrollHeight <= viewport.clientHeight)
        return;
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({
          top: viewport.scrollHeight,
          behavior: reduce ? "auto" : "smooth",
        });
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [currentOpen, streaming, reduce, sections, plain]);

  return (
    <div
      data-state={status}
      aria-busy={streaming}
      data-slot="file-diff"
      className={cn(
        "w-full text-sm [--diff-add:#075c32] [--diff-remove:#a3162e] [--diff-add-bg:#e3f9e9] [--diff-remove-bg:#ffebeb]",
        "dark:[--diff-add:#66e8a4] dark:[--diff-remove:#ff96a1] dark:[--diff-add-bg:#0b251c] dark:[--diff-remove-bg:#34171f]",
        className,
      )}
    >
      <button
        id={triggerId}
        type="button"
        aria-expanded={currentOpen}
        aria-controls={contentId}
        onClick={() => setOpen(!currentOpen)}
        className="group flex min-h-10 sm:pointer-fine:min-h-9 min-w-0 w-full items-center gap-2 rounded-full py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <FileCode2
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/80">
          {title}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <ChangeCount
            value={additions}
            type="added"
            label={t("added", { count: additions })}
          />
          <ChangeCount
            value={deletions}
            type="removed"
            label={t("removed", { count: deletions })}
          />
          <DiffStat additions={additions} deletions={deletions} />
        </span>
        <span className="grid size-4 shrink-0 place-items-center text-muted-foreground/85">
          <IconSwap id={streaming ? "applying" : "applied"}>
            {streaming ? (
              <LoaderCircle
                aria-label={t("applying")}
                className="size-3.5 motion-safe:animate-spin"
              />
            ) : (
              <Check aria-label={t("applied")} className="size-3.5" />
            )}
          </IconSwap>
        </span>
        <motion.span
          aria-hidden="true"
          animate={{ rotate: currentOpen ? 180 : 0 }}
          transition={reduce ? { duration: 0 } : SPRING_SWAP}
          className="shrink-0 text-muted-foreground/85 transition-colors group-hover:text-muted-foreground"
        >
          <ChevronDown className="size-3.5" />
        </motion.span>
      </button>

      <AgentDisclosure
        id={contentId}
        role="region"
        aria-labelledby={triggerId}
        open={currentOpen}
        unmountOnExit
      >
        <div className="pt-1.5 sm:pl-6">
          <div className="group/diff relative overflow-hidden rounded-xl bg-muted/80">
            <div
              ref={viewportRef}
              data-slot="file-diff-viewport"
              aria-live="polite"
              onScroll={({ currentTarget: el }) => {
                follow.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
              }}
              className="scrollbar-hide overflow-auto overscroll-contain outline-none focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
              style={{ maxHeight }}
              dir="ltr"
            >
              <div className="min-w-max font-mono text-xs leading-5">
                <span className="sr-only select-none">{t("changes")}</span>
                {plain !== undefined ? (
                  <pre className="select-text px-3 whitespace-pre">{plain}</pre>
                ) : (
                  sections.map((section) => (
                    <SourceLines
                      key={section.lines[0]?.id}
                      lines={section.lines}
                      language={
                        language ??
                        (sections.length === 1 ? fileLanguage : undefined) ??
                        sourceLanguage(section.file) ??
                        "text"
                      }
                      streaming={streaming}
                    />
                  ))
                )}
              </div>
            </div>

            {canCopy ? (
              // Floats in the corner instead of taking a row of its own. It
              // shows on hover or focus where there is a pointer, always on
              // touch, and stays while "Copied" is showing.
              <div
                className={cn(
                  "absolute top-1.5 right-1.5 transition-opacity duration-150 group-focus-within/diff:opacity-100 group-hover/diff:opacity-100 [@media(hover:none)]:opacity-100",
                  copied ? "opacity-100" : "opacity-0",
                )}
              >
                <Tooltip content={copied ? t("copied") : t("copy")} side="top">
                  <motion.button
                    type="button"
                    aria-label={copied ? t("copied") : t("copy")}
                    onClick={handleCopy}
                    whileTap={reduce ? undefined : { scale: 0.95 }}
                    transition={SPRING_PRESS}
                    className="grid size-7 place-items-center rounded-full border border-border bg-background text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <IconSwap id={copied ? "copied" : "copy"}>
                      {copied ? (
                        <Check className="size-3.5" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </IconSwap>
                  </motion.button>
                </Tooltip>
              </div>
            ) : null}
          </div>
        </div>
      </AgentDisclosure>
    </div>
  );
}
