export const messages = {
  en: {
    title: "Connect a computer",
    intro:
      "On your computer, open Settings → Inf Devices → Connect phone to see the QR code.",
    scan: "Scan QR code",
    photo: "Choose an image",
    camera: "Point the camera at the QR code on your computer.",
    cameraDenied:
      "Allow camera access in Settings or choose an image of the code.",
    systemSettings: "Open Settings",
    review: "Connect to these computers?",
    trust:
      "This phone can read chats and run terminal commands as the user running inf.codes on each computer. Only connect to computers you trust.",
    replace: "This will replace your current connection on this phone.",
    connect: "Connect",
    cancel: "Cancel",
    forget: "Disconnect this phone",
    forgetTitle: "Forget this connection?",
    forgetHint:
      "Chats stay on your computers. If a computer is offline, remove this phone from its notification settings. Scan a new code to reconnect.",
    invalid: "That code could not be read. Use the QR code from Inf Devices.",
    storage:
      "Could not access secure storage. Unlock your phone and try again.",
    failed: "Could not open the workspace.",
    retry: "Try again",
    managing: "Connected computers",
    opening: "Opening workspace",
    browserBack: "Back",
    browserForward: "Forward",
    browserReload: "Reload",
    browserClose: "Close",
    browserOffline: "Computer offline. Reconnecting…",
    browserFailed:
      "Check the site on your computer. HTTPS needs a trusted certificate. Then reload the page.",
    download: "Download update",
    mb: "MB",
    install: "Install update",
    allow: "Allow installs from inf.codes",
  },
  ru: {
    title: "Подключить компьютер",
    intro:
      "На компьютере откройте Настройки → Inf Devices → Подключить телефон, чтобы увидеть QR-код.",
    scan: "Сканировать QR-код",
    photo: "Выбрать изображение",
    camera: "Наведите камеру на QR-код на экране компьютера.",
    cameraDenied:
      "Разрешите доступ к камере в настройках или выберите изображение с кодом.",
    systemSettings: "Открыть настройки",
    review: "Подключить эти компьютеры?",
    trust:
      "С телефона можно будет читать чаты и выполнять команды в терминале от имени пользователя, который запустил inf.codes. Подключайте только доверенные компьютеры.",
    replace: "Текущее подключение на этом телефоне будет заменено.",
    connect: "Подключить",
    cancel: "Отмена",
    forget: "Отключить этот телефон",
    forgetTitle: "Забыть подключение?",
    forgetHint:
      "Чаты останутся на компьютерах. Если компьютер не в сети, отключите телефон в его настройках уведомлений. Для повторного подключения понадобится QR-код.",
    invalid: "Не удалось прочитать код. Используйте QR-код из Inf Devices.",
    storage:
      "Не удалось открыть защищённое хранилище. Разблокируйте телефон и попробуйте ещё раз.",
    failed: "Не удалось открыть рабочее окно.",
    retry: "Повторить",
    managing: "Подключённые компьютеры",
    opening: "Открываем рабочее окно",
    browserBack: "Назад",
    browserForward: "Вперёд",
    browserReload: "Обновить",
    browserClose: "Закрыть",
    browserOffline: "Нет связи с компьютером. Переподключаемся…",
    browserFailed:
      "Проверьте сайт на компьютере. Для HTTPS нужен доверенный сертификат. Затем обновите страницу.",
    download: "Скачать обновление",
    mb: "МБ",
    install: "Установить обновление",
    allow: "Разрешить установку из inf.codes",
  },
};

export type Locale = keyof typeof messages;
export type Copy = typeof messages.en;
