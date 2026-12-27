# inf.codes

Рабочее место для чатов с агентами на нескольких компьютерах. На macOS,
Windows и Linux приложение запускает локальный сервер. На iPhone и Android
тот же интерфейс подключается к серверам через relay. Каждый чат и рабочая
папка остаются на своём компьютере.

## Запуск

Нужны Bun из `package.json`, стабильный Rust, CMake 3.16 или новее,
компилятор C++17 для локального распознавания речи и
[системные зависимости Tauri](https://v2.tauri.app/start/prerequisites/).
На macOS установите CMake через `brew install cmake`. Проверьте, что
`cmake --version` работает в том же терминале, где запускаете сборку.
Выполняйте команды из корня монорепозитория.

```sh
bun install --frozen-lockfile
bun run dev
```

Команда запускает десктоп с общим React-интерфейсом и штатными плагинами.
При первой сборке адаптеров потребуется сеть. Для запуска собранного клиента
используйте `bun run start`, для получения установщика — `bun run build`.
Пользовательская справка на Fumadocs запускается отдельно через `bun run dev:docs`.
Сборку справки выполняет `bun run build:docs`.

Для обычного чата достаточно одного приложения. Для работы с агентом установите
его CLI на компьютере, где будет выполняться задача, и авторизуйтесь в этом CLI.
В настройках откройте "Провайдеры". Рабочую папку выберите при создании чата.
[Голосовой ввод](agents/voice-input.md) включается отдельно. Можно скачать
модель на выбранный компьютер или использовать Codex для расшифровки.

## Несколько компьютеров и телефонов

Сгенерируйте новую группу один раз в закрытом каталоге. В примере три компьютера
и два телефона. Подставьте адрес своего relay.

```sh
bun run relay:pair wss://relay.example.org/v1/state mac server laptop --phone iphone --phone pixel
```

В `.inf.codes.local/` появятся отдельные файлы. Утилита откажется перезаписывать
существующий каталог. Передавайте каждый файл только его владельцу по защищённому
каналу. Ссылка телефона даёт доступ к данным и действиям на всех машинах группы.

- На relay нужен только `relay.json`. Для сервера с доменом см.
  [развёртывание через Docker Compose и nginx](deployment/relay/README.md).
  Для локальной проверки из корня репозитория запустите
  `bun run start:relay`. По умолчанию процесс слушает `127.0.0.1:8787`.
  Прокси должен завершать TLS и пересылать WebSocket на `/v1/state`.
  Для другого пути к файлу задайте `INF_CODES_RELAY_CONFIG`, для адреса
  и порта — `INF_CODES_RELAY_HOST` и `INF_CODES_RELAY_PORT`.
- На Mac передайте путь к его файлу через
  `INF_CODES_NODE_CONFIG="$PWD/.inf.codes.local/mac.json" bun run start`.
  Установленное приложение также читает `node.local.json` в каталоге
  конфигурации приложения. На ноутбуке используйте `laptop.json`.
- Компьютер без графического интерфейса запускайте через
  `bun run start:server .inf.codes.local/server.json`.
- Для QR-кода оставьте личное приглашение `iphone.txt` рядом с `mac.json`
  на доверенном компьютере. Откройте "Настройки → Inf Devices → Телефоны"
  и нажмите "Показать QR-код". На телефоне отсканируйте его из inf.codes,
  проверьте список машин и подтвердите подключение. Для второго телефона
  используйте `pixel.txt`. Можно открыть саму ссылку на телефоне.
- Посмотреть активные подключения к локальному компьютеру можно через
  `bun run cli --node mac devices list`. В приватном терминале без GUI
  код показывает `bun run cli --node mac devices qr iphone`. Не записывайте
  вывод в журнал. Код и ссылка дают доступ, пока действуют ключи группы.
  Скрытие кода через минуту или отключение телефона не отзывают доступ.

Участники сами подключаются к relay. Входящие порты на рабочих компьютерах
не требуются. Для локального теста с симулятором iPhone на том же Mac подойдёт
`ws://127.0.0.1:8787/v1/state`. На физическом телефоне этот адрес указывает
на сам телефон. Для внешнего подключения требуется `wss://`.

## Плагины и CLI

Штатные расширения находятся в `plugins/`, их каталог — в
`plugin-marketplace/`. При запущенном локальном узле `mac` можно выполнить
следующие команды из корня проекта.

```sh
bun run cli --node mac --target server node ping
bun run cli --node mac provider list --all
bun run cli --node mac concurrency-limit status --json
bun run cli --node mac memory catalog
bun run cli memory --help
bun run cli --node mac plugins add examples/chat-count
bun run cli --node mac plugins install chat-count
```

Для одиночного запуска без именованной группы опустите `--node mac`
и `--target server`. CLI получает параметры локального JSON-RPC из
`$INF_CODES_HOME/run/`. Каталог данных по умолчанию — `~/.inf.codes`.
Добавляйте только доверенный код. После добавления пакет можно установить
с телефона. Изменения каталога появятся на подключённых клиентах без перезапуска.

Плагин [Параллельные запуски](agents/concurrency-limit.md) включён сразу.
`bun run cli concurrency-limit global 4` ограничивает число работающих
агентов во всей группе. `bun run cli concurrency-limit host mac auto`
возвращает автоматический лимит на компьютере `mac`.

Встроенная [память агента](agents/memory.md) включена сразу. Команда
`bun run cli plugins disable memory` отключает её для группы, а
`bun run cli plugins enable memory` снова открывает доступ к записям.
Содержимое памяти хранится отдельно на каждом компьютере.

[Визуализации в чате](agents/inline-vis.md) показывают интерактивный HTML
и файлы Markdown в ответах агента. Плагин включён сразу. Для всей группы
используйте `bun run cli plugins disable inline-vis` и `bun run cli plugins enable inline-vis`.

[Секреты](agents/secrets.md) включены по умолчанию. Команда
`bun run cli secret request SERVICE_TOKEN --chat-id "$CHAT_ID" --write-env .env.local`
откроет форму в чате и дождётся ответа. Значение вводят только в форме.
Отключить плагин для группы можно в каталоге или командой
`bun run cli plugins disable secrets`.

## Мобильная сборка

Expo в `apps/app-mobile` открывает локальную сборку общего React-клиента
в WebView. Нативный модуль подключает Rust-клиент relay. Expo Go для
этого проекта не подходит. Turbo сначала собирает `app-frontend` в режиме
`mobile`. Нативные проекты генерируются при сборке, отдельно подготовить
их можно через `bun run init:ios` или `bun run init:android`.

- Для iOS нужны Xcode, CocoaPods и Rust target `aarch64-apple-ios`.
  `bun run build:ios` создаёт Release для устройства в `target/inf-ios`.
  По умолчанию он без подписи. Для установки укажите `APPLE_DEVELOPMENT_TEAM`
  и подготовьте подпись в Xcode.
- Для симулятора на Apple Silicon нужен target `aarch64-apple-ios-sim`,
  на Intel — `x86_64-apple-ios`. `bun run build:ios:sim` создаёт
  `target/inf-ios-simulator/Build/Products/Release-iphonesimulator/infcodes.app`.
- Для Android нужны JDK, Android SDK, `ANDROID_NDK_HOME` с установленным NDK
  и Rust targets `aarch64-linux-android`, `x86_64-linux-android`.
  `bun run build:android` собирает тестовый APK для обеих архитектур в
  `apps/app-mobile/android/app/build/outputs/apk/release/`. Сгенерированный
  проект Expo использует тестовую подпись. Для Google Play нужен свой ключ.

## Скачать сборку

Стабильные версии для компьютера выходят в
[GitHub Releases](https://github.com/inf-codes/inf/releases). На Mac с Apple
Silicon откройте DMG и перенесите inf.codes в "Программы". Для Windows x64
выберите EXE, для Linux x64 с поддержкой Debian-пакетов — DEB. Первый раз
установите приложение вручную. Следующие версии оно скачает в фоне и
предложит перезапуск. Автозагрузка настраивается в "Настройки → Основные".

В [GitHub Actions](https://github.com/inf-codes/inf/actions/workflows/ci.yml)
откройте успешный запуск ветки `main` и раздел Artifacts. Тестовые сборки
хранятся 14 дней. Доступны DMG для macOS, EXE для Windows, DEB для Linux,
тестовый APK, два ZIP для iOS и архив серверных программ. В этих сборках
автообновления отключены, для macOS используется локальная подпись.
Сборки iOS включают поддержку панели Duo. ZIP для симулятора содержит
приложение arm64. Версия для физического устройства требует подписи.

## Выпуск для компьютеров

Отправка нового тега `vX.Y.Z` в `inf-codes/inf` запускает выпуск. Выберите
проверенный коммит и версию выше предыдущей. Версия в приложении и именах
пакетов берётся из тега. Менять вручную `Cargo.toml` не требуется.

После тестов и сборки всех трёх платформ GitHub Actions подписывает
приложение для macOS сертификатом Developer ID, получает билеты Apple
для приложения и DMG, затем подписывает пакеты обновления отдельным
ключом Tauri. В релиз попадают установщики, архив приложения macOS,
подписи и `latest.json`. [Настройки подписи и порядок проверок](agents/updates.md).

## Разработка

- [Архитектура и структура пакетов](agents/architecture.md)
- [Плагины, SDK и точки расширения](agents/plugins.md)
- [Соединения и восстановление](agents/sync.md)
- [Провайдеры и локальные процессы](agents/provider-engine.md)
- [Проверки и сборки](agents/checks.md)

Общие компоненты shadcn лежат в `packages/ui`. Для добавления компонента
используйте `bun run ui:add <имя>`. Перед коммитом выполните
`bun run check` и `bun run test`.
