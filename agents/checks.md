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
- Проверка мобильного крейта на macOS подтверждает компиляцию общей части.
  Для проверки конкретной платформы нужна сборка с её SDK. Не утверждайте,
  что приложение проверено на телефоне, по одному лишь Cargo test.

В итогах различайте локальные тесты, запуск собранных процессов, проверку
файла workflow и фактический запуск GitHub Actions. Не отправляйте изменения
в GitHub только ради запуска CI без запроса пользователя.
