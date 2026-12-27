import type { Plugin } from "@inf.codes/plugin-sdk";
import { Bot } from "lucide-react";
import { ProviderButton } from "./composer";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { ProviderSettings } from "./settings";
import { Submit, Timeline } from "./turn";

export default {
  id: "providers",
  slot: "chats.composer",
  Component: ProviderButton,
  contributions: {
    "chats.submit": Submit,
    "chats.timeline": Timeline,
  },
  settings: [
    {
      id: "models",
      order: 3,
      title: { ru: ru.title, en: en.title },
      icon: <Bot aria-hidden="true" />,
      Component: ProviderSettings,
    },
  ],
} satisfies Plugin;
