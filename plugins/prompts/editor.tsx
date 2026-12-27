import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { useEffect, useId, useRef } from "react";
import { type Draft, type failure, inspect, type PromptRow } from "./model";

interface Props {
  draft: Draft;
  rows: PromptRow[];
  targets: string[];
  pending: boolean;
  error: ReturnType<typeof failure> | null;
  change: (draft: Draft | null) => void;
  onSave: () => void;
}

export function Editor({
  draft,
  rows,
  targets,
  pending,
  error,
  change,
  onSave,
}: Props) {
  const { t } = useTranslation("prompts");
  const name = useId();
  const body = useId();
  const counter = useId();
  const machine = useId();
  const input = useRef<HTMLInputElement>(null);
  const { current, online, conflict, titleLength, textLength, valid } = inspect(
    draft,
    rows,
    targets,
  );
  const stale = !!draft.original && (conflict || error === "conflict");
  const warning = !online
    ? "offlineError"
    : stale
      ? "conflict"
      : error === "offlineError"
        ? null
        : error;
  const disabled = pending || !online || !valid || stale || error === "unknown";
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) input.current?.focus();
  }, []);

  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onSave();
      }}
    >
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={name}>{t("name")}</Label>
        <Input
          ref={input}
          id={name}
          value={draft.title}
          dir="auto"
          required
          className="h-10 sm:h-8"
          readOnly={pending}
          aria-invalid={titleLength > 120}
          onChange={(event) => change({ ...draft, title: event.target.value })}
        />
        {titleLength > 120 && (
          <span role="alert" className="text-xs text-destructive">
            {t("titleLimit")}
          </span>
        )}
      </div>
      <div className="grid min-w-0 gap-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={body}>{t("body")}</Label>
          <span
            id={counter}
            className={
              textLength > 4096
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {textLength} / 4096
          </span>
        </div>
        <Textarea
          id={body}
          aria-describedby={counter}
          value={draft.text}
          required
          dir="auto"
          readOnly={pending}
          className="max-h-[36dvh] min-h-32 resize-y overscroll-contain"
          aria-invalid={textLength > 4096}
          onChange={(event) => change({ ...draft, text: event.target.value })}
        />
      </div>
      {draft.original ? (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {t("storedOn", { node: draft.nodeId })}
        </p>
      ) : (
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={machine}>{t("machine")}</Label>
          <NativeSelect
            id={machine}
            value={draft.nodeId}
            disabled={pending}
            className="w-full [&_select]:h-10 sm:[&_select]:h-8"
            onChange={(event) =>
              change({ ...draft, nodeId: event.target.value })
            }
          >
            {!online && (
              <NativeSelectOption value={draft.nodeId} disabled>
                {draft.nodeId} · {t("offline")}
              </NativeSelectOption>
            )}
            {targets.map((node) => (
              <NativeSelectOption value={node} key={node}>
                {node}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}
      {warning && (
        <p role="alert" className="text-sm text-muted-foreground">
          {t(warning)}
        </p>
      )}
      {stale && current && (
        <details className="min-w-0 text-sm">
          <summary className="cursor-pointer">{t("theirVersion")}</summary>
          <div className="mt-2 max-h-32 overflow-y-auto overscroll-contain rounded-md bg-accent p-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
            <p dir="auto" className="font-medium">
              {current.item.title}
            </p>
            <p dir="auto">{current.item.text}</p>
          </div>
        </details>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          className="min-h-10 sm:min-h-8"
          disabled={pending}
          onClick={() => change(null)}
        >
          {t("cancel")}
        </Button>
        {stale ? (
          <Button
            type="button"
            disabled={pending}
            className="min-h-10 sm:min-h-8"
            onClick={() => change({ ...draft, original: undefined })}
          >
            {t("asCopy")}
          </Button>
        ) : (
          <Button
            type="submit"
            className="min-h-10 sm:min-h-8"
            disabled={disabled}
          >
            {t(pending ? "saving" : "save")}
          </Button>
        )}
      </div>
    </form>
  );
}
