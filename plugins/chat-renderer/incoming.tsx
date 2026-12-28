import { useTranslation } from "@inf.codes/i18n";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { Button } from "@inf.codes/ui/components/button";
import { ChevronRight } from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { type ReactNode, useId, useState } from "react";
import type { Message } from "../chats/model";

function TaskId({ id }: { id: string }) {
  const { t } = useTranslation("chat-renderer");
  const [feedback, setFeedback] = useState<"idCopied" | "copyIdFailed">();
  return (
    <Popover onOpenChange={() => setFeedback(undefined)}>
      <PopoverTrigger className="min-h-8 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-7">
        {t("task")}{" "}
        <code
          dir="ltr"
          className="underline decoration-dotted underline-offset-4"
        >
          {id.slice(0, 8)}
        </code>
        <span className="sr-only">, {t("showTaskId")}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(17rem,var(--available-width))] p-3"
      >
        <PopoverTitle>{t("taskId")}</PopoverTitle>
        <PopoverDescription>
          <code
            dir="ltr"
            className="text-xs select-all [overflow-wrap:anywhere]"
          >
            {id}
          </code>
        </PopoverDescription>
        <Button
          type="button"
          variant="secondary"
          className="min-h-10 sm:min-h-8"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(id);
              setFeedback("idCopied");
            } catch {
              setFeedback("copyIdFailed");
            }
          }}
        >
          {t("copyTaskId")}
        </Button>
        <span role="status" className="text-xs empty:sr-only">
          {feedback && t(feedback)}
        </span>
      </PopoverContent>
    </Popover>
  );
}

export function IncomingMessage({
  origin,
  text,
  open,
  onToggle,
  children,
}: {
  origin: NonNullable<Message["origin"]>;
  text: string;
  open: boolean;
  onToggle: (trigger: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat-renderer");
  const body = useId();
  return (
    <article
      data-slot="message"
      data-from="incoming"
      className="min-w-0 [overflow-wrap:anywhere]"
    >
      {/* Leave the first line above the jump button on narrow screens. */}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={body}
        onClick={(event) => onToggle(event.currentTarget)}
        className="group flex min-h-10 w-full scroll-my-1 items-center gap-2 rounded-md py-1 text-start text-(length:--text-ui) leading-5 text-muted-foreground select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/75 aria-expanded:scroll-mb-20 sm:min-h-8"
      >
        <svg
          aria-hidden="true"
          className="size-[18px] shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M13 4H5a2 2 0 0 0-2 2v14l4-3h11a2 2 0 0 0 2-2v-5M21 3l-9 9m0-5v5h5" />
        </svg>
        <span className={open ? "min-w-0" : "truncate"}>
          {t("fromChat")}{" "}
          <bdi className="font-medium text-foreground">{origin.title}</bdi>
        </span>
        <ChevronRight className="size-3.5 shrink-0 group-aria-expanded:rotate-90 motion-safe:transition-transform" />
      </button>
      <div id={body} hidden={!open} className="ms-2 mt-2 border-s ps-4">
        {open && (
          <StreamingResponse
            status="complete"
            announce={false}
            labels={{ copy: t("copyMessage") }}
            copyText={text}
            trailingActions={<TaskId id={origin.taskId} />}
          >
            <div dir="auto" className="whitespace-pre-wrap">
              {children}
            </div>
          </StreamingResponse>
        )}
      </div>
    </article>
  );
}
