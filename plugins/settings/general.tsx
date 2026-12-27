import { useTranslation } from "@inf.codes/i18n";
import { UpdateSettings } from "./updates";

export function General() {
  const { t } = useTranslation("settings");
  return (
    <section className="space-y-3">
      <h3 className="ui-heading">{t("updates.title")}</h3>
      <UpdateSettings />
    </section>
  );
}
