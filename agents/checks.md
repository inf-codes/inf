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

## Сборки

- `bun run build:frontend` и `bun run build:docs` проверяют разные приложения.
- `bun run build:relay` и `bun run build:server` создают отдельные бинарники.
- `CI=true bun run build:desktop` собирает Tauri для текущей системы. При
  проверке на macOS ищите DMG в `target/release/bundle/dmg`.
- `bun run --cwd apps/app-frontend build:mobile` собирает страницу без SDK.
  `bun run build:ios:sim`, `bun run build:ios` и `bun run build:android` вызывают
  Expo prebuild и нативную сборку. Для iOS используйте последовательный запуск,
  CocoaPods подключает архив под выбранную платформу. Симулятору нужна
  локальная подпись для Keychain. На Android проверьте обе библиотеки JNI в APK.
- Проверка мобильного крейта на macOS подтверждает компиляцию общей части.
  Для проверки конкретной платформы нужна сборка с её SDK. Не утверждайте,
  что приложение проверено на телефоне, по одному лишь Cargo test.

В итогах различайте локальные тесты, запуск собранных процессов, проверку
файла workflow и фактический запуск GitHub Actions. Не отправляйте изменения
в GitHub только ради запуска CI без запроса пользователя.

## Сквозные проверки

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
- В GitHub Actions для push и pull request выполняются проверки веб-части
  и Rust. При успешном push в `main` собираются установщик macOS и архив
  сервисов для Linux. Сверяйте SHA запуска с отправленным коммитом.

## Контейнер relay

В [deployment/relay](../deployment/relay/README.md) лежат Dockerfile и
Kustomize. Отдельная проверка GitHub Actions собирает образ, тестирует старт
без сети с синтетическими ключами и валидирует обе схемы Kubernetes.
Шаблон публикации и развёртывания оставлен вне `.github/workflows`.
В штатных проверках не используйте учётные данные кластера или реальную группу.
