import { registerTranslations } from "@inf.codes/i18n";
import en from "./locales/models.en.json";
import ru from "./locales/models.ru.json";

export const modelNamespace = "chat-models";
registerTranslations(modelNamespace, { en, ru });
