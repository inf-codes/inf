export const repo = "https://github.com/inf-codes/inf";
export const host = "https://inf.codes";
export const help = "https://docs.inf.codes";
export const languages = { ru: "/", en: "/en" } as const;
export type Language = keyof typeof languages;

export const content = {
  ru: {
    title: "Управляйте агентами с любого устройства",
    heading: ["Управляйте агентами", "с любого устройства"],
    description:
      "Запускайте Codex и Claude Code на своих компьютерах. Продолжайте работу в чате и терминале с телефона.",
    navigation: "Навигация",
    skip: "К содержанию",
    download: "Скачать",
    install:
      "Сначала установите inf.codes на компьютер. Чтобы продолжить с телефона, подключите его по QR-коду.",
    pair: "Как подключить телефон",
    releases: "Все версии и подписи",
    iosPending: "Бета скоро откроется",
    features: "Возможности",
    plugins: "Плагины",
    pluginDescription:
      "Плагины для работы с агентами, чатами и проектами в inf.codes. Найдите нужный плагин и узнайте, как включить его в приложении.",
    docs: "Документация",
    questions: "Вопросы",
    otherLanguage: "English",
    preview: "Интерфейс inf.codes",
    desktop: "На компьютере",
    mobile: "На телефоне",
    enlarge: "Увеличить снимок",
    close: "Закрыть",
    details: "Открыть в справке",
    screens: {
      chat: {
        label: "Чаты",
        description:
          "У каждого чата свой компьютер, рабочая папка и агент. История доступна и за столом, и в дороге.",
        alt: "Чат с Codex о поиске по проектам в Atlas",
      },
      terminal: {
        label: "Терминал",
        description:
          "Запустите тесты на рабочей машине и следите за выводом с телефона. Терминал останется открытым при смене чата.",
        alt: "Результаты запуска тестов в терминале под чатом",
      },
      devices: {
        label: "Устройства",
        description:
          "Подключайте телефоны по QR-коду. Дайте каждому устройству имя и отзывайте доступ у любого телефона отдельно.",
        alt: "Подключённые компьютеры и телефон в Inf Devices",
      },
    },
    faq: [
      {
        title: "Как начать работу?",
        body: "Установите inf.codes на компьютер. В настройках выберите этот компьютер и включите установленного на нём агента. Создайте чат и выберите проект и модель под полем сообщения.",
        link: "Первые шаги",
        url: `${help}/`,
      },
      {
        title: "Какие устройства поддерживаются?",
        body: "На macOS, Windows и Linux можно работать с агентами и проектами. iPhone и Android подключаются к компьютеру через приложение. Компьютер должен оставаться в сети.",
        link: "Подключение телефона",
        url: `${help}/mobile`,
      },
      {
        title: "Где выполняется код?",
        body: "Команды и инструменты агента запускаются на выбранном компьютере. Там же остаются проект и история чата. Данные, необходимые для ответа, обрабатывает выбранный вами провайдер.",
        link: "Настройка агентов",
        url: `${help}/agents`,
      },
      {
        title: "Что видит сервер связи?",
        body: "Устройства устанавливают между собой зашифрованное соединение через relay. Сервер пересылает зашифрованные сообщения. Ключи хранятся на ваших устройствах.",
        link: "Управление доступом",
        url: `${help}/mobile`,
      },
      {
        title: "Можно ли расширить возможности приложения?",
        body: "Да. В каталоге можно включать и отключать необязательные плагины и устанавливать свои с компьютера. Изменения применяются на всех устройствах группы.",
        link: "Открыть каталог плагинов",
        url: "/plugins",
      },
    ],
    back: "Наверх",
  },
  en: {
    title: "Your coding agents on any device",
    heading: ["Your coding agents,", "on any device"],
    description:
      "Run Codex and Claude Code on your computers. Pick up the same chats and terminals on your phone.",
    navigation: "Navigation",
    skip: "Skip to content",
    download: "Download",
    install:
      "Install inf.codes on your computer first. To continue on your phone, pair it with the computer using a QR code.",
    pair: "How to pair a phone",
    releases: "All releases and signatures",
    iosPending: "Beta coming soon",
    features: "Features",
    plugins: "Plugins",
    pluginDescription:
      "Explore plugins for agents, chats and projects in inf.codes. Find the tools you need and see how to enable them in the app.",
    docs: "Documentation",
    questions: "FAQ",
    otherLanguage: "Русский",
    preview: "The inf.codes interface",
    desktop: "On desktop",
    mobile: "On your phone",
    enlarge: "Enlarge screenshot",
    close: "Close",
    details: "Read the guide",
    screens: {
      chat: {
        label: "Chats",
        description:
          "Each chat has its own computer, working folder and agent. Pick up the conversation at your desk or on the go.",
        alt: "A conversation with Codex about project search in Atlas",
      },
      terminal: {
        label: "Terminal",
        description:
          "Run tests on your work computer and follow the output on your phone. The terminal stays open when you switch chats.",
        alt: "Test results in the terminal below the conversation",
      },
      devices: {
        label: "Devices",
        description:
          "Pair phones with a QR code. Give each device a name and revoke access for individual phones.",
        alt: "Connected computers and phone in Inf Devices",
      },
    },
    faq: [
      {
        title: "How do I get started?",
        body: "Install inf.codes on your computer. In settings, select that computer and enable an agent installed on it. Start a chat and choose a project and model below the message box.",
        link: "Getting started",
        url: `${help}/en`,
      },
      {
        title: "Which devices can I use?",
        body: "Run agents and projects on macOS, Windows or Linux. Connect from the app on iPhone or Android while the computer is online.",
        link: "Pair a phone",
        url: `${help}/en/mobile`,
      },
      {
        title: "Where does my code run?",
        body: "Commands and agent tools run on the computer you choose. Your project and chat history stay there. Your selected provider processes the information it needs to respond.",
        link: "Set up an agent",
        url: `${help}/en/agents`,
      },
      {
        title: "What can the relay see?",
        body: "Your devices establish an end-to-end encrypted connection through the relay. The server forwards encrypted messages. The keys stay on your devices.",
        link: "Manage access",
        url: `${help}/en/mobile`,
      },
      {
        title: "Can I extend the app?",
        body: "Yes. Use the catalog to turn optional plugins on or off, or install your own from a computer. Changes apply to every device in the group.",
        link: "Browse plugins",
        url: "/en/plugins",
      },
    ],
    back: "Back to top",
  },
} as const;
