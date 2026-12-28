import { useTranslation } from "@inf.codes/i18n";
import type { Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { CodeBlock } from "@inf.codes/ui/agents/code-block";
import { useReplyBlock } from "../chat-renderer/response";
import { FileBlock } from "./file-block";
import { parseDirective } from "./preview";
import { HtmlPreview } from "./views";

function InlineVis({ dispatch }: PluginContext) {
  const block = useReplyBlock();
  const { t } = useTranslation("inline-vis");
  if (!block) return null;
  if (block.kind === "directive") {
    const target = parseDirective(block.body);
    return target ? (
      <FileBlock dispatch={dispatch} target={target} />
    ) : (
      <p role="alert" className="text-sm text-muted-foreground">
        {t("invalid")}
      </p>
    );
  }
  if (block.status === "streaming")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("writing")}
      </p>
    );
  if (block.status !== "closed" || !block.body.trim()) return block.fallback;
  return (
    <HtmlPreview
      html={block.body}
      source={<CodeBlock code={block.body} language="html" maxHeight={440} />}
    />
  );
}

export default {
  id: "inline-vis",
  slot: "chat-renderer.blocks",
  optional: true,
  Component: InlineVis,
} satisfies Plugin;
