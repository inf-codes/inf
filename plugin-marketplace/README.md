# Каталоги плагинов inf.codes

Официальный каталог [marketplace.json](marketplace.json) входит в сборку сервера.
Код стандартных плагинов лежит в [plugins/](../plugins). У каждой записи есть
`source: "builtin:<id>"`, версия, признак `required`, методы, разрешённые вызовы,
точка подключения UI и описание на русском и английском языках.

При первом запуске все штатные плагины включены. Отключать можно плагины
с `required: false`, например боковую панель чатов (`chat-list`), память
агента (`memory`) и [лимиты запуска](../agents/concurrency-limit.md)
(`concurrency-limit`). Чаты и записи памяти остаются на своих компьютерах.
Отключение [запросов секретов](../agents/secrets.md) (`secrets`) закроет
незавершённые формы и сохранит уже записанные файлы.
Для проверки на тестовой группе из корня репозитория выполните

```sh
bun run cli plugins search чаты
bun run cli plugins info chat-list@inf.codes
bun run cli plugins disable chat-list
bun run cli plugins enable chat-list
```

Для команд `plugins` нужен работающий локальный узел. По умолчанию CLI обращается
к `desktop`. Для другого узла укажите, например, `bun run cli --node mac plugins list`.
Управлять списком источников через `marketplace` можно и без запущенного узла.

## Локальный каталог

Создайте рядом с репозиторием директорию `my-store` с тремя файлами. Пример
добавляет серверную команду `machine-info.current`, которая вызывает `node.ping`
через SDK. Для серверного плагина UI необязателен.

В `my-store/marketplace.json` опишите пакет и укажите его поддиректорию.

```json
{
  "name": "team",
  "plugins": [
    {
      "id": "machine-info",
      "title": "Сведения о машине",
      "description": "Возвращает имя узла, платформу и архитектуру.",
      "version": "1.0.0",
      "category": "Устройства",
      "tags": ["узел", "система"],
      "source": "path:machine-info"
    }
  ]
}
```

В `my-store/machine-info/inf.codes.plugin.json` перечислите методы и разрешения.

```json
{
  "api": 1,
  "id": "machine-info",
  "title": "Сведения о машине",
  "version": "1.0.0",
  "server": "./server.ts",
  "methods": ["current"],
  "calls": ["node.ping"]
}
```

В `my-store/machine-info/server.ts` экспортируйте методы по умолчанию.

```ts
export default {
  current(api: { call(plugin: string, method: string): unknown }) {
    return api.call("node", "ping");
  },
};
```

Зарегистрируйте каталог и проверьте, что CLI видит новую запись.

```sh
bun run cli marketplace add path:../my-store
bun run cli marketplace list
bun run cli plugins info machine-info@team
bun run cli plugins install machine-info@team
```

Последняя команда выводит источник, версию, методы, разрешения и слот UI. При
первой установке без `--yes` она завершается с ошибкой до сборки локального кода.
Проверьте исходники и разрешения. Если доверяете пакету для всей группы, выполните

```sh
bun run cli plugins install machine-info@team --yes
bun run cli machine-info current
```

CLI собирает пакет и передаёт его локальному серверу через `plugins.import`.
Затем `plugins.install` включает его в группе. Импорт через `--target` запрещён.
Участникам группы передаётся относительный путь `path:machine-info`.

## Каталог по HTTPS

Для HTTPS нужен готовый JSON-пакет `{ manifest, app, server }`. Соберите его
из того же примера и посчитайте SHA-256 по точным байтам файла.

```sh
bun -e '
  import { buildPackage } from "./apps/cli/src/build.ts";
  const bundle = await buildPackage("../my-store/machine-info");
  const body = JSON.stringify(bundle);
  await Bun.write("../my-store/machine-info.json", body);
  console.log(new Bun.CryptoHasher("sha256").update(body).digest("hex"));
'
```

Для отдельного каталога задайте новое имя. В записи плагина замените `source`
на полный адрес вида `https://store.example.org/machine-info.json` и добавьте
`sha256` с выведенными 64 строчными шестнадцатеричными символами. Разместите
файлы на сервере и передайте адрес каталога в
`bun run cli marketplace add https://store.example.org/marketplace.json`.
После публикации сохраните точное содержимое JSON, включая пробелы и переводы строк.
CLI сверяет хэш перед разбором пакета. Для каталога и пакета используйте прямые
HTTPS-ссылки без логина, пароля, строки запроса, фрагмента и перенаправлений.

## Что синхронизируется

- Добавление и обновление источника читают только метаданные. Список источников
  хранится локально в `$INF_CODES_HOME/marketplaces.sqlite3`, по умолчанию в
  `~/.inf.codes`. До одобрения внешние предложения видны в поиске CLI.
- После импорта карточка и установка попадают в общий каталог. Из интерфейса
  на компьютере и телефоне можно управлять уже одобренными пакетами.
  `plugins install <id>` активирует одобренную версию. Для перехода на новую
  повторите `plugins install <id>@<имя-каталога> --yes` после проверки версии.
- `marketplace refresh [имя]` перечитывает включённые источники. Если обновление
  не удалось, сохраняется последний рабочий каталог. `marketplace disable <имя>`
  приостанавливает обновления и скрывает предложения из поиска.
  `marketplace enable <имя>` перечитывает источник перед включением.
  `marketplace remove <имя>` забывает источник. Установленные пакеты продолжают
  работать. Официальный каталог управляется сборкой.
- Если несколько каталогов предлагают один свободный ID, укажите `id@каталог`.
  Для занятого ID сервер проверяет совпадение имени каталога и `source`.
  Пакет с тем же ID из другого источника не заменит существующий.

## Ограничения

Имена каталогов соответствуют `^[a-z][a-z0-9._-]{0,63}$`. Имя `inf.codes`
зарезервировано. Для ID плагина и метода действует `^[a-z][a-z0-9-]{0,63}$`.
В одном каталоге каждый ID встречается один раз. Поля `id`, `title` и `version`
должны совпадать с манифестом пакета. Поддерживается API 1.

| Поле                         | Максимум в UTF-8    |
| ---------------------------- | ------------------- |
| Каталог и локальный манифест | по 1 МиБ            |
| Собранный пакет              | 512 КиБ             |
| `title`, `category`          | по 120 байт         |
| `version`                    | 48 байт             |
| `description`                | 1024 байта          |
| `source` в записи            | 512 байт            |
| `tags`                       | 24 тега по 64 байта |

Источник `path:` допустим только внутри локального каталога. Пакет должен
лежать в его поддиректории. Для UI и вызовов между плагинами см.
[пример с React и сервером](../examples/chat-count) и [контракт SDK](../agents/plugins.md).
Проверки каталога и CLI запускаются командой `bun test plugin-marketplace apps/cli`.

## Как встроить один плагин в другой

Штатный чат предоставляет область `chats.widgets` над полем ввода.
[Вопросы агента](../agents/ask-user-question.md) используют её для формы
ответа. Плагин `ask-user-question` можно отключить в каталоге.
[Счётчик чатов](../examples/chat-count/app.tsx) занимает её и открывает
собственную область `<Slot name="details" />`. Компонент `Slot` приходит
через аргумент `defineApp`. В [манифесте второго плагина](../examples/chat-sources/inf.codes.plugin.json)
адрес этой области указан в поле `"slot": "chat-count.details"`.

Чтобы проверить пример без публикации, откройте на компьютере **Плагины →
Каталог → Установить из папки**. По очереди выберите `examples/chat-count`
и `examples/chat-sources` и подтвердите установку каждого плагина.
Для установки через CLI выполните из корня проекта

```sh
bun run cli plugins add examples/chat-count
bun run cli plugins add examples/chat-sources
bun run cli plugins install chat-count
bun run cli plugins install chat-sources
```

Оба плагина появятся в активном чате. Выключите `chat-sources`, чтобы убрать
только вложенную строку. Если выключить `chat-count`, его область исчезнет
вместе со строкой. Порядок установки не важен.

Чтобы добавить страницу настроек, укажите в манифесте
`"settings": [{"id":"display","title":{"ru":"Вид","en":"Display"}}]`.
Компонент получит `page === "display"` при открытии этой страницы.
`saveSettings` заменяет локальные настройки плагина JSON-объектом до 16 КиБ.
Новые значения получают все открытые представления плагина на этом устройстве.
