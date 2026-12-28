import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useChatService,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowUpRight,
  CalendarClock,
  CalendarPlus,
} from "@inf.codes/ui/components/icons";
import { useState } from "react";
import { chatIdentity } from "../chat-renderer/disclosure";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { Editor } from "./editor";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { Manager } from "./manager";
import { plugin, revision, showTasks } from "./model";
import { ProposalBlock } from "./proposal";

function QuickCreate(context: PluginContext) {
  const { selected } = useWorkbench();
  if (!selected || selected.subagent) return null;
  const { nodeId, id } = selected;
  return (
    <ChatAction
      key={chatIdentity(context.state, nodeId, id).key}
      {...context}
      nodeId={nodeId}
      chatId={id}
    />
  );
}

function ChatAction({
  nodeId,
  chatId,
  ...context
}: PluginContext & { nodeId: string; chatId: string }) {
  const { t } = useTranslation(plugin);
  const service = useChatService();
  const [open, setOpen] = useState(false);
  const ready =
    revision(context.state, nodeId) !== undefined &&
    context.state.nodes[nodeId]?.online &&
    service?.turn(context.state, nodeId, chatId)?.status === "completed";
  return (
    <>
      {ready && (
        <ActivityButton
          compact
          label={t("quick")}
          icon={CalendarPlus}
          onClick={() => setOpen(true)}
        />
      )}
      {open && (
        <Editor
          {...context}
          service={service}
          nodeId={nodeId}
          source={chatId}
          close={(saved) => {
            setOpen(false);
            if (saved) showTasks();
          }}
        />
      )}
    </>
  );
}

function Page(context: PluginContext) {
  const service = useChatService();
  const navigation = useWorkbench();
  const visible = useRoute() === "/automations";
  const { scope } = chatIdentity(
    context.state,
    context.state.local ?? "",
    undefined,
  );
  return (
    <Manager
      key={scope}
      {...context}
      visible={visible}
      navigation={navigation}
      service={service}
    />
  );
}

function Launcher() {
  const { t } = useTranslation(plugin);
  const route = useRoute();
  return (
    <ActivityButton
      icon={CalendarClock}
      active={route === "/automations"}
      label={t("title")}
      onClick={showTasks}
    />
  );
}

function Title() {
  const { t } = useTranslation(plugin);
  return (
    <h1 className="flex min-w-0 items-center gap-2 font-semibold text-sm">
      <CalendarClock className="size-4 shrink-0" aria-hidden="true" />
      <span className="truncate">{t("title")}</span>
    </h1>
  );
}

function Settings() {
  const { t } = useTranslation(plugin);
  return (
    <div className="grid gap-3">
      <p className="ui-hint">{t("settingsHint")}</p>
      <Button className="min-h-10 w-fit" variant="outline" onClick={showTasks}>
        {t("manage")} <ArrowUpRight aria-hidden="true" />
      </Button>
    </div>
  );
}

export default {
  id: plugin,
  optional: true,
  slot: "activityBar",
  Component: Launcher,
  contributions: {
    "title.automations": Title,
    "page.automations": Page,
    "workbench.tools": QuickCreate,
    "chat-renderer.blocks": ProposalBlock,
  },
  settings: [
    {
      id: "tasks",
      title: { ru: ru.title, en: en.title },
      icon: <CalendarClock aria-hidden="true" />,
      Component: Settings,
    },
  ],
} satisfies Plugin;
