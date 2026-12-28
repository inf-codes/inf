import type { Plugin } from "@inf.codes/plugin-sdk";
import { Bot } from "@inf.codes/ui/components/icons";
import { ProviderController } from "./composer";
import { fetchDetails, fetchSubagentLog } from "./details";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { readProviders, readTurn } from "./model";
import { agentInfo } from "./presentation";
import { ProviderSettings } from "./settings";

export default {
  id: "providers",
  slot: "chats.runtime",
  Component: ProviderController,
  chat: {
    agents: (state, nodeId) => readProviders(state, nodeId).map(agentInfo),
    turn: readTurn,
    details: fetchDetails,
    subagentLog: fetchSubagentLog,
    action: (action, payload) => ({ plugin: "providers", action, payload }),
  },
  settings: [
    {
      id: "models",
      order: 5,
      title: { ru: ru.title, en: en.title },
      icon: <Bot aria-hidden="true" />,
      Component: ProviderSettings,
    },
  ],
} satisfies Plugin;
