const messages = {
  en: {
    title: "Connect a computer",
    intro:
      "On your computer, open Settings → Devices → Connect phone to see the QR code.",
    scan: "Scan QR code",
    photo: "Choose an image",
    camera: "Point the camera at the QR code on your computer.",
    cameraDenied:
      "Allow camera access in Settings or choose an image of the code.",
    systemSettings: "Open Settings",
    review: "Connect this phone?",
    replace: "Approval will replace the current connection on this phone.",
    back: "Back to workspace",
    trust:
      "This phone can read chats and run commands on the computers in this network. Only connect to a network you trust.",
    connect: "Connect",
    cancel: "Cancel",
    invalid:
      "That code could not be read or has expired. Use a new invitation from Devices.",
    storage:
      "Could not access device storage. Unlock your phone and try again.",
    failed: "Could not open the workspace",
    retry: "Try again",
    manual: "Enter invitation code",
    code: "Invitation code",
    next: "Continue",
    opening: "Opening workspace",
    joining: "Connecting…",
    pending: "Compare emoji",
    full: "Full fingerprint",
    hide: "Hide fingerprint",
    verify:
      "Approve on the computer only if all seven emoji appear in the same order on both devices.",
    refused:
      "Pairing was not approved or the code expired. Create a new invitation to try again.",
    unavailable: "The computer is offline. Check its connection and try again.",
    cancelling: "Cancelling…",
    cancelFailed:
      "Could not cancel. Try again or decline on the owner computer.",
  },
  ru: {
    title: "Подключить компьютер",
    intro:
      "На компьютере откройте Настройки → Устройства → Подключить телефон, чтобы увидеть QR-код.",
    scan: "Сканировать QR-код",
    photo: "Выбрать изображение",
    camera: "Наведите камеру на QR-код на экране компьютера.",
    cameraDenied:
      "Разрешите доступ к камере в настройках или выберите изображение с кодом.",
    systemSettings: "Открыть настройки",
    review: "Подключить этот телефон?",
    replace:
      "После подтверждения новое подключение заменит текущее на этом телефоне.",
    back: "Вернуться в приложение",
    trust:
      "С телефона можно будет читать чаты и выполнять команды на компьютерах этой сети. Подключайтесь только к доверенной сети.",
    connect: "Подключить",
    cancel: "Отмена",
    invalid:
      "Не удалось прочитать код или срок его действия истёк. Создайте новое приглашение в разделе «Устройства».",
    storage:
      "Не удалось открыть хранилище. Разблокируйте телефон и попробуйте ещё раз.",
    failed: "Не удалось открыть рабочее окно",
    retry: "Повторить",
    manual: "Ввести код приглашения",
    code: "Код приглашения",
    next: "Продолжить",
    opening: "Открываем рабочее окно",
    joining: "Подключаемся…",
    pending: "Сверьте эмодзи",
    full: "Показать отпечаток",
    hide: "Скрыть отпечаток",
    verify:
      "Подтвердите подключение на компьютере, только если все семь эмодзи на обоих устройствах идут в одном порядке.",
    refused:
      "Подключение не подтверждено или срок действия кода истёк. Создайте новое приглашение.",
    unavailable:
      "Компьютер не в сети. Проверьте подключение и повторите попытку.",
    cancelling: "Отменяем…",
    cancelFailed:
      "Не удалось отменить. Попробуйте ещё раз или отклоните запрос на компьютере владельца.",
  },
};
export const copy = Intl.DateTimeFormat()
  .resolvedOptions()
  .locale.toLowerCase()
  .startsWith("ru")
  ? messages.ru
  : messages.en;
