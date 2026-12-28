# Проверки

Выполняйте из корня репозитория.

```sh
bun install --frozen-lockfile
bun run check
bun run test
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
```

Команда `check` запускает Biome и TypeScript через Turbo. Команда `test`
покрывает Bun и весь Cargo workspace. Для быстрой проверки обмена между
машинами используйте `cargo test --locked -p inf-codes-relay --tests`.

Для [голосового ввода](voice-input.md) нужны CMake и компилятор C++17.
Запустите `cargo test --locked -p inf-codes-runtime --lib voice::`
и `bun test plugins/voice plugins/providers/bridge/voice.test.ts`.
В `test:mobile` сценарий `voice.browser.ts` проверяет отдельную страницу
настроек, установку и смену модели, диктовку через оба сервиса и сохранение
черновика при ошибке. Проверка с настоящими весами запускается отдельно.

Для ENV и лимитов провайдера выполните
`cargo test --locked -p inf-codes-runtime --test providers environment::`.
В `test:mobile` сценарий `provider-limits.browser.ts` проверяет предзагрузку
до открытия списка чатов, смену сервера, обновление всех лимитов, повторное
открытие без запроса, отключение плагина, запись и удаление ENV.

Для [лимитов запуска](concurrency-limit.md) выполните
`cargo test --locked -p inf-codes-runtime concurrency_limit`.
Тесты используют локальные процессы и relay на loopback. Они проверяют
очередь, отмену, повтор с вложениями, общий предел, обрывы связи, отключение
плагина и перезапуск. В `test:mobile` сценарий `concurrency-limit.browser.ts`
проверяет настройки при смене ширины, изменении с другого устройства и потере
ответа, переключатель в каталоге и отмену в чате.

Для [запроса секретов](secrets.md) выполните `bun test ./plugins/secrets`
и `cargo test --locked -p inf-codes-runtime secret`. Тесты проверяют обработку
dotenv, гонку двух клиентов через relay, отключение во время хода и отсутствие
значений в ответе тестового провайдера и истории. Используйте вымышленные
значения и изолированные папки.

Для [установки из папки](plugins.md#установка-из-папки) выполните

```sh
bun run build:providers
cargo test --locked -p inf-codes-bridge --features desktop --lib desktop::local_plugins -- --include-ignored
cargo test --locked -p inf-codes-runtime --lib plugins::local
bun run build:frontend
bun test ./apps/app-frontend/tests/local-plugins.browser.ts
```

Нативный тест собирает `examples/chat-count` и вызывает его метод на узле
в памяти. Chrome с тестовым мостом Tauri проверяет подтверждение, отмену,
обновление, ошибки и запуск виджета в чате. Тест сравнивает цвет, размер
и список шрифтов в iframe виджета и рабочем окне. На телефоне выбор папки скрыт.

## Уведомления

Для [уведомлений](push-notifications.md) выполните

```sh
cargo test --locked -p inf-codes-runtime push_notifications
bun test ./plugins/push-notifications ./apps/app-mobile/tests ./packages/app/mobile-bridge/tests
bun run build:frontend
bun run --cwd apps/app-frontend build:mobile
bun test ./apps/app-frontend/tests/push-notifications.browser.ts
```

Тесты используют синтетические адреса и локальный имитатор Expo. Проверьте
отзыв телефона без имени, запоздалый ответ о старом адресе, отмену отложенной
доставки после прочтения и переход к нужному узлу при одинаковых ID чатов.
Chrome открывает обе production-сборки с тестовыми мостами. Эти проверки
не подтверждают доставку на устройство.

В сборках с [настройками Expo](updates.md#настройки-github-actions) проверьте
на iPhone и Android выдачу разрешения, кнопку "Проверить", приход уведомления
при закрытом приложении, открытие нужного чата и прекращение доставки после
отзыва. Используйте отдельный тестовый чат. На desktop отдельно проверьте
системное разрешение и переход по баннеру в установленном приложении.

## Сборки

- `bun run build:frontend`, `bun run build:web` и `bun run build:docs` проверяют
  клиент, лендинг и справку по отдельности. Для двух запущенных production-сборок
  на портах 3100 и 3101 выполните `bun test ./apps/web/tests/sites.browser.ts`
  с установленным Chrome. Для другого адреса задайте `WEB_URL` и `DOCS_URL`.
  Тест проверяет обе локали, снимки интерфейса, узкий экран, ссылки и поиск.
  Страницы политики конфиденциальности должны открываться из подвала без
  JavaScript, помещаться на экране шириной 320 пикселей и сохранять раздел
  при переключении языка.
  На ширинах от 390 до 5120 пикселей он также проверяет, что панорама
  центрирована, сохраняет пропорции и не растягивается шире исходника.
  Лендинг должен оставаться тёмным при обеих системных темах.
  Для общего маскота проверьте также взгляд, улыбку и уменьшенное движение
  в браузерном тесте сайтов и статус хода в `mobile-page.browser.ts` клиента.
  В [workflow](../.github/workflows/relay.yml) задачу `verify-sites` выполняет
  машина GitHub. После неё `deploy-sites` на продовом раннере принимает только
  push или ручной запуск из `main`. Порядок проверок после выкладки описан
  в [deployment/sites](../deployment/sites/README.md).
- `bun run build:relay` и `bun run build:server` создают отдельные бинарники.
- `CI=true bun run build:desktop` собирает Tauri для текущей системы. При
  проверке на macOS ищите DMG в `target/release/bundle/dmg`.
- `bun run --cwd apps/app-frontend build:mobile` собирает страницу без SDK.
  Затем `bun run --cwd apps/app-frontend test:mobile` открывает тот же
  `dist-mobile/page.js` в установленном Chrome через Playwright с тестовым
  мостом Expo. Проверяйте открытие списка по `/`, сохранение текста при
  изменении ширины и отправку на выбранный компьютер. Тест ленты проверяет
  порядок текста и команд при обновлении потока, задержке каждой из двух
  частей истории и повторном открытии чата на узком экране, а также порядок
  параллельных запусков и переход к конкретному подагенту из ответа.
  Сценарий `appearance.browser.ts` проверяет открытие Inf Devices, переходы
  между настройками оформления и чатов, выбор языка в выпадающем списке
  касанием и клавиатурой, видимость названия языка, возврат фокуса,
  смену трёх тем, сохранение подтверждения удаления и уменьшение движения
  при переходе с узкого окна на широкое.
  Тест [визуализаций](inline-vis.md) проверяет изоляцию HTML, интерактивность
  при переходе из потока в историю, относительные ресурсы, Markdown,
  узкую раскладку и переключатель в каталоге.
  С тестовыми часами проверяются порог появления долгой команды, обновление
  вывода над полем ввода и скрытие панели после завершения. Тест списка
  проверяет сворачивание при поступлении событий, выбор журнала, возврат
  к черновику и повторное открытие списка на узком экране. Тест настроек проектов
  проверяет выбор компьютера, добавление, переименование, отмену и подтверждение
  удаления, потерю ответа и восстановление связи. Тест каталога плагинов
  проверяет сетку при смене ширины, переходы между вкладками, поиск, фильтры,
  восстановление прокрутки и управление установкой через тестовый мост.
  Для инструментов разработки тот же сценарий проверяет независимые
  переключатели, подсветку, поиск, фильтры, копирование и сохранение черновика.
  Список слотов и начальные состояния проверяйте через `bun test ./plugins/slot-catalog`,
  обновление каталога через `cargo test --locked -p inf-codes-runtime --lib plugins::tests`.
  Тест [вопросов агента](ask-user-question.md) проверяет положение формы
  над редактором, черновик при смене чата, одиночный и множественный
  выбор, свой вариант, закрытие, настройку срока и отключение плагина.
  Тест формы секретов проверяет маскировку, смену узла при совпадающем ID
  чата, разрыв связи, потерю ответа, отмену и переключатель в каталоге.
  Тест [памяти](memory.md) проверяет выбор узла и проекта, поиск, версии,
  конфликт при записи, удаление и отключение через каталог.
  Тест генерации воспроизводит смену статусов, ошибку и повтор чтения,
  проверяет переход в историю, открытие с клавиатуры, копирование через
  тестовый буфер и увеличение на узком экране. Тест сравнивает байты
  скачанного оригинала с исходными, проверяет передачу в Web Share и
  тестовый мост Tauri, в том числе открытие веб-ссылки с клавиатуры.
  Проверка терминала
  охватывает общий экран, поиск в 500 сессиях, ввод, смену чата и компьютера,
  восстановление связи и закрытие вкладки с другого устройства. В `plugins.browser.ts`
  проверьте исчезновение и возврат панели через каталог с сохранением черновика.
  Встраивайте код после обработки динамических импортов Vite, до вычисления хеша CSP.
- `bun run build:ios:sim`, `bun run build:ios` и `bun run build:android` вызывают
  Expo prebuild и нативную сборку. Для iOS используйте последовательный запуск,
  CocoaPods подключает архив под выбранную платформу. Симулятору нужна
  локальная подпись для Keychain. На Android проверьте обе библиотеки JNI в APK.
  CI передаёт бандл Hermes из каждой сборки на стандартный ввод
  `bun apps/app-mobile/scripts/verify-webview.ts`. Проверка ищет полное
  содержимое актуальной страницы, включая хеш скрипта в CSP.
- Проверка мобильного крейта на macOS подтверждает компиляцию общей части.
  Для проверки конкретной платформы нужна сборка с её SDK. Не утверждайте,
  что приложение проверено на телефоне, по одному лишь Cargo test.

В итогах различайте локальные тесты, запуск собранных процессов, проверку
файла workflow и фактический запуск GitHub Actions. Не отправляйте изменения
в GitHub только ради запуска CI без запроса пользователя.

## Сквозные проверки

- Для [браузера](browser.md) выполните `cargo test --locked -p inf-codes-runtime --lib browser:: -- --include-ignored`
  с установленным Chrome или Chromium. Тест использует локальный HTTP-стенд,
  relay на loopback и клиент телефона. Он проверяет разрешения после
  перехвата управления и размер JPEG при повороте. Второй сценарий проверяет
  cookie после перезапуска Chrome. После `bun install --frozen-lockfile`
  и `bun run build:frontend` выполните
  `bun test ./apps/app-frontend/tests/browser-local.browser.ts` для проверки
  iframe, сохранения состояния при сворачивании, React Grab и передачи
  управления. После мобильной сборки выполните
  `bun test ./apps/app-frontend/tests/browser.browser.ts` для проверки правой
  панели, разворота, подгонки по высоте и ширине, касаний, клавиатуры,
  смены компьютера и восстановления связи. Для сравнения скорости доставки
  на анимации запустите тот же Rust-тест с `INF_BROWSER_BENCH=1` и добавьте
  `--nocapture` после `--include-ignored`. Это замер до клиента relay,
  без декодирования в WebView.

- `cargo test --locked -p inf-codes-runtime --lib terminal::` проверяет PTY,
  валидацию аргументов, блокировку всех методов при отключении, сохранение
  сессии и два независимых клиента одного терминала через relay.
  В Windows CI отдельно запускает оболочку через ConPTY. Нагрузочный тест
  `five_hundred_live_shells` запускается только на выделенном Linux-раннере.
  На рабочей машине он может исчерпать общий пул PTY.

- Проверьте собранный адаптер командой
  `target/release/inf-codes-provider --self-check` после `bun run build:providers`.
  Команда загружает адаптеры без входа в аккаунт и без запросов к моделям.
- На тестовом узле задайте отдельный абсолютный `INF_CODES_HOME` с
  `providers.json` вида `{"builtins":false,"providers":[]}`. Для проверки
  синхронизации достаточно режима "Без ассистента". Не подключайте к тестовой
  группе рабочие данные. Проверяйте сообщения в обе стороны, разрыв соединения
  и получение нового снимка после восстановления.
- При изменении выбора модели проверьте открытие меню до ответа провайдера,
  после фоновой загрузки и при недоступном CLI. Убедитесь, что смена компьютера
  или папки не показывает список из другого проекта.

## GitHub Actions

[CI and builds](../.github/workflows/ci.yml) runs when a pull request opens,
reopens or receives new commits. Branch pushes, including merges into `main`
and pushes to `release/*`, do not trigger it. On `main`, the
[relay](#%D0%BA%D0%BE%D0%BD%D1%82%D0%B5%D0%B9%D0%BD%D0%B5%D1%80-relay)
and [sites](../deployment/sites/README.md) run their own checks before deployment.

- `Quick checks` compares the PR merge commit with its base on Linux. Changes
  limited to `agents/` or the root README skip dependency installation. For
  individual apps, including `apps/docs`, the job checks types and runs Bun
  tests for the affected workspaces. Changes to shared dependencies, the SDK
  or plugin UI code run all type checks and Bun tests. Run
  `bun test ./.github/quick-checks.test.ts` to check the selection rules.
- Rust changes trigger rustfmt, Cargo metadata checks and tests for affected
  crates that can run without Tauri. [Relay and sites](../.github/workflows/relay.yml)
  covers relay and sync tests when the relay, protocol or Cargo manifests change.
  Run the full suite for changes to native desktop code.
- Manual runs default to `target=checks`. Both manual runs and stable
  [release tags](updates.md) run the full suite, including Biome, TypeScript,
  Bun tests, browser tests and builds of the CLI, both versions of the shared
  UI and both sites. The `macos-26-intel` runner runs rustfmt, Clippy and tests
  for the entire Cargo workspace.
- To build test packages after the full checks on `main`, select `desktop`,
  `ios`, `android`, `mobile` (both mobile platforms), `services` or `all`.
  On `release/*`, only mobile builds are available, even with `all`. Other
  branches run checks only. Manual runs never publish releases or upload to
  TestFlight. Only the release job for a stable tag in the upstream repository
  receives `contents: write`.
- Check the run SHA and the list of uploaded artifacts. GitHub retains finished
  packages for 14 days. Verify Apple builds and signatures on arm64.

- Для desktop проверьте DMG, NSIS и DEB с нативным процессом провайдеров.
  В Windows проверьте целостность NSIS и извлеките адаптер через 7-Zip. В Linux
  распакуйте DEB через `dpkg-deb --extract` и отдельно распакуйте серверный архив.
  В сборках `main` macOS использует `APPLE_SIGNING_IDENTITY=-`. В релизе
  проверяйте подпись Developer ID, билеты Apple для приложения и DMG,
  а также Gatekeeper для обеих копий приложения. Монтируйте DMG только для
  чтения и проверяйте подпись вложенного `.app` через `codesign --verify --deep --strict`.
  В каждом из четырёх пакетов запустите именно вложенный `inf-codes-provider`
  с аргументом `--self-check`. Подпись при упаковке может изменить поведение
  уже проверенного бинарника. Загрузка всех четырёх адаптеров и проверка SQLite
  проходят без входа в аккаунт и запросов к моделям.
  Для iOS проверьте два ZIP с `.app`, один для симулятора с локальной подписью
  и один без подписи для устройства. В заданиях `ios` и `testflight`
  сверяйте версию Xcode и iOS SDK в журнале. Задание `ios-sdk` проверяет
  `avrea-macos-27-8-vcpu`. Если подходящего SDK нет, для обеих операций
  используется стандартный образ GitHub `xcode-27`. В каждом задании нужна
  последняя стабильная версия Xcode с iOS SDK от 27.2. Проверьте наличие
  `verticalBarEdge` в обоих исполняемых файлах. На Android проверьте тестовую подпись
  APK, встроенный JS и обе библиотеки JNI. Отдельно проверяйте выравнивание
  для страниц по 16 КиБ у записей APK через `zipalign -c -P 16 4` и у каждого
  сегмента `LOAD` всех упакованных `.so` через `llvm-objdump -p`. Для Linux
  также собирается архив сервера, провайдера и relay.

## Релиз приложений и обновления desktop и Android

```sh
bun test apps/app-desktop/release.test.ts apps/app-mobile/tests/release.test.ts apps/web/tests/installers.test.ts
cargo test --locked -p inf-codes-bridge --features desktop desktop::updates
bun run build:frontend
bun test ./apps/app-frontend/tests/updates.browser.ts
bun test apps/app-mobile/tests/updates.test.ts packages/app/mobile-bridge/tests/messages.test.ts
bun run --cwd apps/app-frontend build:mobile
bun test ./apps/app-frontend/tests/android-updates.browser.ts
bash -n apps/app-desktop/signing-keychain.sh
bash -n apps/app-desktop/notarize.sh
bash -n apps/app-mobile/scripts/sign-ios.sh
bash -n apps/app-mobile/scripts/select-xcode.sh
actionlint .github/workflows/ci.yml
```

Для проверки архива без загрузки задайте `INF_RELEASE_VERSION` и
`INF_IOS_BUILD_NUMBER`, выполните `bun run --cwd apps/app-mobile build:ios:archive`.
В `target/infcodes.xcarchive/Products/Applications/infcodes.app` сверьте
версию, номер сборки, arm64, `verticalBarEdge` и содержимое `main.jsbundle`.
Сборка Android запускает `:inf-relay:test` для фильтра версий,
адресов, проверки размера, хеша, пакета и подписи. После успешного запуска
проверяется наличие тестов в отчёте JUnit для `ApkReleaseTest`. CI сверяет наличие права
установки только в APK из тега. Для тегов проверьте подпись Android и оба
номера версии на раннере `android-sign`.
На телефоне с релизным APK проверьте смену лимитной сети на безлимитную,
перезапуск с готовым файлом, отказ и выдачу разрешения на установку из
inf.codes, отмену системного диалога и обновление с сохранением привязки.
Сборку 0.1.0 обновляйте вручную. В следующих релизах проверяйте переход из
предыдущей версии через "Основные".
После публикации проверьте скачивание всех четырёх установщиков без входа
в GitHub. Сверьте редиректы `/download/{macos,windows,linux,android}` с
опубликованными файлами. Тест лендинга проверяет переход к кнопкам с клавиатуры
на обоих языках. Для iOS отдельно проверьте обработку в App Store Connect, доступ
внешней группе и установку по публичной ссылке TestFlight.

Chrome открывает production-сборку с тестовым мостом Tauri. Сценарий
проверяет обе локали, фоновую и ручную проверку, возврат сети, прогресс,
блокировку установки при ошибке подписи, повтор после отмены и ошибки,
отключение автозагрузки и отсутствие раздела в сборке без ключа.
Для полной проверки перехода нужны две [релизные версии](updates.md).

## Контейнер relay

В [deployment/relay](../deployment/relay/README.md) описаны Docker Compose,
nginx и проверка после обновления. Перед отправкой выполните
`RELAY_TAG=verify docker compose -f deployment/relay/compose.yaml config -q`,
`bash -n deployment/relay/host/deploy.sh` и `actionlint .github/workflows/relay.yml`.

На GitHub `verify` проверяет Rust, собирает образ и поднимает Compose с
синтетическими ключами. Проверяются ответ 401 на WebSocket-запрос без токена,
адрес порта, UID и обмен новой пары через контейнер на loopback.

Pull requests stop after verification. Once verification passes, `deploy` runs
on the dedicated runner for pushes that change the relay on `main` and for
manual runs on `main` targeting `relay` or `all`. Tag pushes skip this workflow.

Сверяйте SHA запуска, метку образа, состояние контейнера и ответ через WSS.
Для обмена кадрами используйте отдельную пару без рабочих данных.
Тесты в `apps/relay/tests/public.rs` проверяют публичное сопряжение без
регистрации, изоляцию пар, повторное занятие места и подключение после
разрыва. Модуль `rooms` также проверяет освобождение квоты и совместимость
со статическими парами.

## Подключение телефона

После `bun run build:frontend` выполните
`bun test ./apps/app-frontend/tests/devices.browser.ts`. Проверяются явная
выдача отдельных QR, закрытие, таймер, скрытие после подключения и отзыв
доступа у выбранного телефона.
`cargo test --locked -p inf-codes-runtime --lib devices::` проверяет выдачу,
перенос старой привязки, сохранение только после рукопожатия, восстановление
двух соединений и отзыв одного без разрыва второго через loopback.
Эти же тесты проверяют валидацию и синхронизацию имён и иконок.
`cargo test --locked -p inf-codes-runtime --test plugins` проверяет, что
соседний сервер не получает оформление телефона. После мобильной сборки
`bun test ./apps/app-frontend/tests/device-profiles.browser.ts` проверяет
редактирование с телефона, конфликт изменений, потерю сети, сброс и подпись
в поле сообщения.
Для отдельной проверки на production без рабочих данных выполните
`cargo test --locked -p inf-codes-runtime --lib production_desktop_pairing -- --ignored`
и [тест нативного мобильного клиента](sync.md).
