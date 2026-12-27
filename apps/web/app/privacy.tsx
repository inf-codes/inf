import { type Language, repo } from "./content";

export const privacy = {
  ru: {
    title: "Политика конфиденциальности",
    date: "28 декабря 2026 года",
    summary:
      "У inf.codes нет базы пользовательских аккаунтов. Мы не храним на своих серверах копии ваших чатов, файлов и команд терминала. В приложении и на сайте нет рекламных трекеров и нашей аналитики поведения.",
    sections: [
      {
        title: "На ваших устройствах",
        body: "История чата и вложения хранятся на компьютере, который вы выбрали для этого чата. Там же запускаются агенты и команды. Телефон хранит данные подключения в защищённом хранилище системы. Подключайте только свои или доверенные устройства. Тот, у кого есть действующий QR-код или ссылка подключения, может получить доступ к переписке и терминалу.",
      },
      {
        title: "При подключении",
        body: "Устройства шифруют сообщения до отправки и хранят ключи у себя. Наш сервер связи пересылает зашифрованные данные и не может прочитать их содержимое. Для соединения и ограничения нагрузки он обрабатывает IP-адреса, случайные токены и объём трафика. Запись об активной паре хранится в памяти до отключения обоих устройств.",
      },
      {
        title: "Камера, фото и микрофон",
        body: "Камера нужна для сканирования QR-кода. Вы можете выбрать изображение с кодом или прикрепить файл к сообщению. Запись голоса начинается по вашему действию. При локальном распознавании аудио обрабатывает выбранный компьютер. В режиме Codex компьютер отправляет запись в OpenAI. Разрешения можно отозвать в настройках устройства.",
      },
      {
        title: "Уведомления на телефоне",
        body: "Когда вы подключаете уведомления, выбранный компьютер сохраняет адрес доставки телефона. Для доставки через Expo и службу уведомлений Apple или Google он передаёт адрес, текст уведомления и идентификаторы компьютера, чата, подписки и события. Автоматические уведомления сообщают о событии без текста переписки. В уведомлениях от плагинов и команд может быть текст, который указал отправитель. Отключите подписку в настройках уведомлений на телефоне или компьютере.",
      },
      {
        title: "Сервисы, которые вы выбираете",
        body: 'Когда вы используете агента, его провайдер может получить текст запроса, вложения, фрагменты кода и результаты команд. Установленные вами плагины могут обращаться к другим сервисам в рамках своих разрешений. Проверьте условия этих сервисов перед передачей данных. В режиме "Без ассистента" сообщение не отправляется агенту.',
      },
      {
        title: "Сайт, загрузки и бета-тест",
        body: "Для ответа на запрос сайт и справка обрабатывают IP-адрес и данные HTTP-запроса. Журналы посещений отключены. При ошибке технические сведения о запросе могут попасть в журнал сервера. Установщики и обновления загружаются с GitHub, модели распознавания речи — с Hugging Face. При тестировании через TestFlight Apple предоставляет разработчику сведения об установке, сеансах, сбоях и отправленных вами отзывах. Мы используем их для исправления ошибок и улучшения приложения.",
      },
      {
        title: "Удаление данных и обратная связь",
        body: "Удалите чат в приложении, чтобы стереть его историю и вложения на компьютере. Файлы проекта останутся на месте. В Inf Devices можно отозвать доступ телефона, а на самом телефоне — отключиться и стереть сохранённое подключение. Данные, уже переданные другому сервису, удаляются по его правилам. Если вы прислали нам отзыв, мы получили его текст, приложенные файлы и указанные контакты. Чтобы попросить удалить их, ответьте в той же переписке или обратитесь через TestFlight.",
      },
    ],
    contacts:
      "Общие вопросы можно задать на GitHub. Не публикуйте личные данные, ключи и коды подключения.",
    apple: "Какие данные получает TestFlight",
  },
  en: {
    title: "Privacy policy",
    date: "December 28, 2026",
    summary:
      "inf.codes has no user account database. We do not store copies of your chats, files or terminal commands on our servers. Our apps and websites have no advertising trackers or behavioral analytics of our own.",
    sections: [
      {
        title: "On your devices",
        body: "The computer you choose for a chat stores its history and attachments and runs your agents and commands. Your phone saves pairing details in the operating system’s secure storage. Pair only devices you trust. Anyone with a valid pairing code or link could gain access to your chats and terminal.",
      },
      {
        title: "When devices connect",
        body: "Your devices encrypt messages before sending them and keep the keys on the devices. Our relay forwards encrypted data and cannot read its contents. It processes IP addresses, random connection tokens and traffic volume to connect devices and limit load. It keeps an active pair in memory until both devices disconnect.",
      },
      {
        title: "Camera, photos and microphone",
        body: "The camera scans pairing codes. You can also choose an image of a code or attach a file to a message. Voice recording starts when you request it. With local transcription, your chosen computer processes the audio. In Codex mode, the computer sends the recording to OpenAI. You can revoke permissions in your device settings.",
      },
      {
        title: "Phone notifications",
        body: "When you connect notifications, the computer you choose stores your phone's push address. To deliver alerts through Expo and the Apple or Google push service, it sends the address, notification text and identifiers for the computer, chat, subscription and event. Automatic alerts describe the event without including chat content. Alerts from plugins and commands may include text supplied by the sender. Disconnect the subscription in notification settings on your phone or computer.",
      },
      {
        title: "Services you choose",
        body: "When you use an agent, its provider may receive your prompt, attachments, code excerpts and command output. Plugins you install may contact other services within their permissions. Check each service’s policies before sharing data. Messages in No assistant mode are not sent to an agent.",
      },
      {
        title: "Websites, downloads and beta testing",
        body: "Our website and documentation process your IP address and HTTP request to serve each page. Access logs are disabled. Server error logs may contain technical request details. Downloads and updates come from GitHub and speech recognition models from Hugging Face. When you use TestFlight, Apple shares installation, session and crash information and feedback you submit with us. We use this information to fix issues and improve the app.",
      },
      {
        title: "Deleting data and contacting us",
        body: "Delete a chat in the app to erase its history and attachments from the computer. Project files stay in place. Revoke a phone’s access in Inf Devices, then disconnect on the phone to clear the saved connection. Other services handle deletion of data you sent them under their own policies. If you send us feedback, we receive what you write, any attachments and the contact details you include. To request deletion, reply in the same conversation or contact us through TestFlight.",
      },
    ],
    contacts:
      "You can ask general questions on GitHub. Keep personal information, keys and pairing codes out of public issues.",
    apple: "How TestFlight handles your data",
  },
} as const;

export function Privacy({ lang }: { lang: Language }) {
  const t = privacy[lang];
  return (
    <article className="policy frame">
      <h1>{t.title}</h1>
      <time dateTime="2026-12-28">{t.date}</time>
      <p className="summary">{t.summary}</p>
      {t.sections.map(({ title, body }) => (
        <section key={title}>
          <h2>{title}</h2>
          <p>{body}</p>
        </section>
      ))}
      <p>{t.contacts}</p>
      <div className="references">
        <a href={`${repo}/issues`}>GitHub Issues</a>
        <a href="https://testflight.apple.com/#privacy-data">{t.apple}</a>
      </div>
    </article>
  );
}
