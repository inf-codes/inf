import { useI18n } from "@inf.codes/ui-runtime";

export function useVoiceLabels() {
  return useI18n().t;
}
