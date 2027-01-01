import { useI18n, type Variables } from "@inf.codes/ui-runtime";
import messages from "./locales/models.en.json";

export function useModelLabels() {
  const { t } = useI18n("models", messages);
  return t as (key: keyof typeof messages, props?: Variables) => string;
}
