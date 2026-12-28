import { useTranslation } from "@inf.codes/i18n";
import { type PluginContext, useChatService } from "@inf.codes/plugin-sdk";
import type { Turn } from "@inf.codes/plugin-sdk/chat";
import { ContextMeter } from "@inf.codes/ui/agents/context-meter";
import { Button } from "@inf.codes/ui/components/button";
import { Gauge } from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { useChatComposer, useChatSurface } from "../chats/model";

export function ContextUsage({
  value,
}: {
  value: NonNullable<Turn["context"]>;
}) {
  const { t, i18n } = useTranslation("chat-composer");
  const { format } = new Intl.NumberFormat(i18n.language);
  const tokens = t("tokens", { used: format(value.used) });
  return (
    <div data-context-meter="" className="flex shrink-0 items-center">
      {value.limit ? (
        <ContextMeter
          ringOnly
          formatTokens={format}
          className="@max-[27rem]/editor:static"
          align="end"
          side="top"
          labels={{ warning: t("nearLimit") }}
          limit={value.limit}
          segments={[{ key: "used", label: t("context"), tokens: value.used }]}
        />
      ) : (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                aria-label={tokens}
                title={tokens}
                size="icon"
                variant="ghost"
                className="rounded-full text-muted-foreground"
              >
                <Gauge className="size-4" aria-hidden="true" />
              </Button>
            }
          />
          <PopoverContent side="top" align="end" className="w-fit p-3">
            <PopoverTitle className="text-xs tabular-nums">
              {tokens}
            </PopoverTitle>
          </PopoverContent>
        </Popover>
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
