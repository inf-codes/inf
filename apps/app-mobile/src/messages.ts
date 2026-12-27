export const messages = {
  en: {
    title: "Connect a computer",
    intro:
      "In inf.codes on your computer, open Settings → Inf Devices and show the QR code for this phone.",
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
      "To reconnect, scan the QR code again. Your chats will stay on the computers.",
    invalid: "That code could not be read. Use the QR code from Inf Devices.",
    storage:
      "Could not access secure storage. Unlock your phone and try again.",
    failed: "Could not open the workspace.",
    retry: "Try again",
    managing: "Connected computers",
    opening: "Opening workspace",
  },
  ru: {
    title: "Подключить компьютер",
    intro:
      "В inf.codes на компьютере откройте Настройки → Inf Devices и покажите QR-код для этого телефона.",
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
      "Чтобы подключиться снова, понадобится QR-код. Чаты останутся на компьютерах.",
    invalid: "Не удалось прочитать код. Используйте QR-код из Inf Devices.",
    storage:
      "Не удалось открыть защищённое хранилище. Разблокируйте телефон и попробуйте ещё раз.",
    failed: "Не удалось открыть рабочее окно.",
    retry: "Повторить",
    managing: "Подключённые компьютеры",
    opening: "Открываем рабочее окно",
  },
};

export type Locale = keyof typeof messages;
export type Copy = typeof messages.en;
