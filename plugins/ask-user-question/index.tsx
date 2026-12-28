import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { MessageCircleQuestionMark } from "@inf.codes/ui/components/icons";
import {
  QuestionPanel,
  useQuestionDrafts,
} from "../chat-renderer/interactions";
import { useChatComposer } from "../chats/model";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { QuestionSettings } from "./settings";

function QuestionCard({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("ask-user-question");
  const { id, nodeId, online } = useChatComposer();
  const service = useChatService();
  const turn = service?.turn(state, nodeId, id);
  const drafts = useQuestionDrafts(state, service);
  if (!service || !id || turn?.question?.plugin?.id !== "ask-user-question")
    return null;

  return (
    <QuestionPanel
      action={service.action}
      turn={turn}
      nodeId={nodeId}
      chatId={id}
      online={online}
      dispatch={dispatch}
      drafts={drafts}
      extras={{
        dismiss: {
          plugin: "ask-user-question",
          action: "dismiss",
          payload: {
            id,
            turnId: turn.id,
            questionId: turn.question.id,
          },
        },
        dismissLabel: t("dismiss"),
        invalid: t("invalid"),
        otherLabel: t("other"),
        notePlaceholder: t("note"),
        preview: (text) => (
          <div className="mb-1 max-h-52 min-w-0 overflow-auto overscroll-contain rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap sm:ml-8">
            <ChatResponse text={text} />
          </div>
        ),
      }}
    />
  );
}

export default {
  id: "ask-user-question",
  optional: true,
  slot: "chats.widgets",
  Component: QuestionCard,
  settings: [
    {
      id: "questions",
      title: { ru: ru.title, en: en.title },
      icon: <MessageCircleQuestionMark aria-hidden="true" />,
      Component: QuestionSettings,
    },
  ],
} satisfies Plugin;
