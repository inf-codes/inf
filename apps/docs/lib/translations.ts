import { uiTranslations } from "fumadocs-ui/i18n";
import { i18n } from "./i18n";

export const translations = i18n
  .translations()
  .extend(uiTranslations())
  .add({
    en: { displayName: "English" },
    ru: {
      displayName: "Русский",
      "Choose a language(language switcher)": "Выберите язык",
      "Language(language switcher)": "Язык",
      "Search(search trigger)": "Поиск",
      "Search(search dialog)": "Поиск",
      "Open Search(search trigger)(aria-label)": "Открыть поиск",
      "Close Search(search dialog)(aria-label)": "Закрыть поиск",
      "No results found(search dialog)": "Ничего не найдено",
      "Search failed(search dialog)": "Не удалось выполнить поиск",
      "Search failed, showing results for {query}(search dialog)":
        'Поиск недоступен. Показаны результаты для запроса "{query}".',
      "On this page(table of contents)": "На этой странице",
      "Table of Contents(inline table of contents)": "Содержание",
      "No Headings(table of contents)": "На странице нет разделов",
      "Previous Page(pagination)": "Назад",
      "Next Page(pagination)": "Далее",
      "Copy Text(code block)(aria-label)": "Скопировать код",
      "Copied Text(code block)(aria-label)": "Код скопирован",
      "Copy Anchor Link(heading anchor)(aria-label)": "Скопировать ссылку",
      "Copied Anchor Link(heading anchor)(aria-label)": "Ссылка скопирована",
      "Toggle Theme(theme switcher)(aria-label)": "Сменить тему",
      "Light(theme switcher)(aria-label)": "Светлая",
      "Dark(theme switcher)(aria-label)": "Тёмная",
      "System(theme switcher)(aria-label)": "Системная",
      "Collapse Sidebar(sidebar)(aria-label)": "Свернуть меню",
      "Hide Sidebar(sidebar)": "Скрыть меню",
      "Show Sidebar(sidebar)": "Показать меню",
      "Theme(site menu)": "Тема",
      "Options(aria-label)": "Параметры",
      "Open Sidebar(sidebar)(aria-label)": "Открыть меню",
      "Close Sidebar(sidebar)(aria-label)": "Закрыть меню",
      "Open Sidebar(aria-label)": "Открыть меню",
      "Close Sidebar(aria-label)": "Закрыть меню",
      "Skip to Content(skip link)": "Перейти к содержимому",
    },
  });
