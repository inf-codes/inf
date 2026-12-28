import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { Cloud, Laptop, MicOff } from "@inf.codes/ui/components/icons";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@inf.codes/ui/components/tabs";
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
      className="min-w-0 gap-3"
    >
      <div className="ui-card @container flex flex-wrap items-center justify-between gap-3 p-[clamp(12px,1rem,16px)]">
        <h3 className="text-sm font-medium">{t("service")}</h3>
        <TabsList
          aria-label={t("service")}
          className="w-full max-w-[22rem] group-data-horizontal/tabs:h-auto @max-[16rem]:flex-col @max-[16rem]:items-stretch"
        >
          {choices.map(({ id, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              className="h-auto min-h-9 px-1 text-(length:--text-ui) whitespace-normal [overflow-wrap:anywhere] pointer-coarse:min-h-[44px] @max-[16rem]:flex-none @max-[16rem]:py-1"
            >
              <Icon
                className="size-3.5 @max-[22rem]:hidden"
                aria-hidden="true"
              />
              {t(id)}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {choices.map(({ id, description }) => (
        <TabsContent key={id} value={id} className="min-w-0 space-y-5">
          <p className="ui-hint">{t(description)}</p>
          {id === "local" && mode === "local" && <LocalModels {...context} />}
        </TabsContent>
      ))}
    </Tabs>
  );
}
