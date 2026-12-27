import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@inf.codes/ui/components/tabs";
import { Cloud, Laptop, MicOff } from "lucide-react";
import { LocalModels } from "./model-list";
import { useVoice, voice } from "./preferences";

export { requestSetup } from "./model-list";

const choices = [
  { id: "off", icon: MicOff, description: "hidden" },
  { id: "local", icon: Laptop, description: "localPrivacy" },
  { id: "codex", icon: Cloud, description: "privacy" },
] as const;

export function VoiceSettings(context: PluginContext) {
  const { t } = useTranslation("voice");
  const mode = useVoice();
  return (
    <Tabs
      value={mode}
      onValueChange={(next) => {
        if (next === "off" || next === "local" || next === "codex")
          voice.set(next);
      }}
      className="min-w-0 gap-4"
    >
      <TabsList
        aria-label={t("service")}
        className="w-full group-data-horizontal/tabs:h-11 sm:w-[22rem] sm:group-data-horizontal/tabs:h-9"
      >
        {choices.map(({ id, icon: Icon }) => (
          <TabsTrigger key={id} value={id} className="text-[13px]">
            <Icon className="size-3.5 max-sm:hidden" aria-hidden="true" />
            {t(id)}
          </TabsTrigger>
        ))}
      </TabsList>
      {choices.map(({ id, description }) => (
        <TabsContent key={id} value={id} className="min-w-0 space-y-5">
          <p className="text-[13px] leading-5 text-muted-foreground">
            {t(description)}
          </p>
          {id === "local" && mode === "local" && <LocalModels {...context} />}
        </TabsContent>
      ))}
    </Tabs>
  );
}
