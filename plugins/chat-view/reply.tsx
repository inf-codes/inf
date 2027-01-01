import { Slot } from "@inf.codes/ui-runtime";
import { memo, type ReactNode } from "react";
import { Markdown } from "./markdown";
import { type ReplyVisuals, segmentBlocks } from "./visuals";

export const ReplyMarkdown = memo(function ReplyMarkdown({
  text,
  streaming,
  disclosureId,
  visuals,
  offset = 0,
}: {
  text: string;
  streaming: boolean;
  disclosureId?: string;
  visuals?: ReplyVisuals;
  offset?: number;
}) {
  const blocks = visuals && segmentBlocks(visuals.blocks, offset, text.length);
  if (!visuals || !blocks?.length)
    return (
      <Markdown
        answer
        text={text}
        streaming={streaming}
        disclosureId={disclosureId}
      />
    );

  const { chatId, turnId, archived } = visuals;
  const parts: ReactNode[] = [];
  let cursor = 0;
  function prose(end: number) {
    const value = text.slice(cursor, end);
    if (value.trim())
      parts.push(
        <Markdown
          answer
          key={cursor}
          disclosureId={disclosureId && JSON.stringify([disclosureId, cursor])}
          text={value}
          streaming={streaming && end === text.length}
        />,
      );
  }
  for (const block of blocks) {
    const start = block.start - offset;
    prose(start);
    cursor = block.end - offset;
    parts.push(
      <div key={`visual-${start}`} className="min-w-0">
        <Slot
          name="chat.widgets/v1"
          context={{
            preview: {
              tag: "external" in block.data ? "VISUALIZE" : "INLINE_VIS",
              data: block.data,
              chatId,
              turnId,
              archived,
            },
          }}
        />
        <div className="hidden first:block">
          <Markdown
            answer
            text={text.slice(start, cursor)}
            streaming={streaming}
          />
        </div>
      </div>,
    );
  }
  prose(text.length);
  return <div className="min-w-0 space-y-3">{parts}</div>;
});
