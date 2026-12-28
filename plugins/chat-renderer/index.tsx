import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import { ChatLocale } from "@inf.codes/ui/components/chat-locale";
import { ChatSite } from "@inf.codes/ui/components/chat-response";
import { useChatSite } from "../browser/phone";
import { useChatComposer, useChatSurface } from "../chats/model";
import { ChatView, useChatView } from "./disclosure";
import { SubagentView } from "./subagent-view";
import { TurnWidgets } from "./subagents";
import { EmptyChat, History } from "./thread";
import { Timeline } from "./turn";

function ChatRenderer({ state, dispatch }: PluginContext) {
  const { t, i18n } = useTranslation("chat-renderer");
  const { nodeId } = useChatComposer();
  const { chat, selected, delivery } = useChatSurface();
  const service = useChatService();
  const control = state.catalog.get("inf-control");
  const view = useChatView(
    { state, dispatch },
    chat?.nodeId ?? nodeId,
    chat?.item.id,
  );
  const site = useChatSite(state, chat, view);
  return (
    <ChatView key={view?.key} value={view}>
      <ChatSite value={site}>
        <ChatLocale locale={i18n.language}>
          {chat && selected?.subagent ? (
            view?.readJournal && (
              <SubagentView
                key={JSON.stringify([
                  chat.key,
                  selected.subagent.turnId,
                  selected.subagent.id,
                ])}
                chat={chat}
                child={selected.subagent}
                state={state}
                dispatch={view.readJournal}
              />
            )
          ) : chat ? (
            <History
              key={chat.key}
              chat={chat}
              deliveryScope={JSON.stringify([
                view?.journalScope,
                control?.revision,
                control?.writer,
              ])}
              currentTurnId={
                service?.turn(state, chat.nodeId, chat.item.id)?.id
              }
              dispatch={dispatch}
              busy={delivery?.mode === "busy"}
            />
          ) : selected ? (
            <div
              role="status"
              className="grid min-h-0 flex-1 place-content-center text-(length:--text-ui) text-muted-foreground"
            >
              {t(state.nodes[nodeId]?.online ? "loading" : "offlineHistory")}
            </div>
          ) : (
            <EmptyChat />
          )}
        </ChatLocale>
      </ChatSite>
    </ChatView>
  );
}

export default {
  id: "chat-renderer",
  slot: "chats.renderer",
  Component: ChatRenderer,
  contributions: {
    "chat-renderer.timeline": Timeline,
    "chat-renderer.response": Timeline,
    "chats.widgets": TurnWidgets,
  },
} satisfies Plugin;
