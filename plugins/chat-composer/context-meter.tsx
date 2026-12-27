import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import type { Turn } from "@inf.codes/plugin-sdk/chat";
import { ContextMeter } from "@inf.codes/ui/agents/context-meter";
import { useChatComposer, useChatSurface } from "../chats/model";

export function ContextUsage({
  value,
}: {
  value: NonNullable<Turn["context"]>;
}) {
  const { t, i18n } = useTranslation("chat-composer");
  return (
    <div
      data-context-meter=""
      className="flex items-center @max-[38rem]/editor:absolute @max-[38rem]/editor:right-0 @max-[38rem]/editor:-top-10"
    >
      {value.limit ? (
        <ContextMeter
          className="max-w-full grayscale"
          align="end"
          side="top"
          labels={{ warning: t("nearLimit") }}
          limit={value.limit}
          segments={[{ key: "used", label: t("context"), tokens: value.used }]}
        />
      ) : (
        <span className="text-xs text-muted-foreground tabular-nums @max-[38rem]/editor:rounded-full @max-[38rem]/editor:bg-card @max-[38rem]/editor:px-2">
          {t("tokens", {
            used: new Intl.NumberFormat(i18n.language).format(value.used),
          })}
        </span>
      )}
    </div>
  );
}

export function ChatContextMeter({ state }: PluginContext) {
  const service = useChatService();
  const { nodeId, id } = useChatComposer();
  const { delivery } = useChatSurface();
  const turn = service?.turn(state, nodeId, id);
  const choice = delivery?.selector?.choice;
  if (!id || !turn?.context) return null;
  if (
    delivery?.selector &&
    (choice?.provider !== turn.choice.provider ||
      choice?.model !== turn.choice.model)
  )
    return null;
  return <ContextUsage value={turn.context} />;
}
