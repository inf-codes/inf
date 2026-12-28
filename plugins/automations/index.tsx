import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useChatService,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { ArrowUpRight, CalendarClock, CalendarPlus } from "lucide-react";
import { useState } from "react";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { Editor } from "./editor";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { Manager } from "./manager";
import { plugin, revision, showTasks } from "./model";
import { ProposalBlock } from "./proposal";

function QuickCreate(context: PluginContext) {
  const { t } = useTranslation(plugin);
  const { selected } = useWorkbench();
  const service = useChatService();
  const [open, setOpen] = useState(false);
  if (!selected || selected.subagent) return null;
  const { nodeId, id } = selected;
  if (
    revision(context.state, nodeId) === undefined ||
    !context.state.nodes[nodeId]?.online ||
    service?.turn(context.state, nodeId, id)?.status !== "completed"
  )
    return null;
  return (
    <>
      <ActivityButton
        compact
        label={t("quick")}
        icon={CalendarPlus}
        onClick={() => setOpen(true)}
      />
      {open && (
        <Editor
          {...context}
          key={JSON.stringify([nodeId, id])}
          nodeId={nodeId}
          source={id}
          close={(saved) => {
            setOpen(false);
            if (saved) showTasks();
          }}
        />
      )}
    </>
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
    "page.automations": Manager,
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
