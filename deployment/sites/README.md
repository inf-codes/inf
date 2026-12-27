# Лендинг и справка

[inf.codes](https://inf.codes) и [docs.inf.codes](https://docs.inf.codes)
работают на одном хосте с [relay](../relay/README.md). У сайтов отдельный проект
Compose. nginx принимает HTTPS, приложения слушают только адреса
`127.0.0.1:3100` и `127.0.0.1:3101` на хосте. Справке нужен Next.js для поиска.

## Выпуск

[Workflow](../../.github/workflows/relay.yml) отслеживает приложения `web`
и `docs`, пакеты `ui` и `tsconfig`, корневые `package.json`, `bun.lock` и файлы
`deployment/sites` за исключением Markdown. В PR и других ветках проверка
ограничивается одноразовой машиной GitHub. Там `verify-sites` собирает
два образа из Git, запускает их через Compose и проверяет страницы в Chrome.
Изменение только workflow проверяет оба стека без их перезапуска.

При push в `main` после проверки запускается `deploy-sites`. Для повторного
выпуска только сайтов выполните `gh workflow run relay.yml --ref main -f target=sites`.
Выбор `relay` обновляет только relay, `all` обновляет оба стека.

Оставьте группе `relay-production` доступ только к `inf-codes/inf` и
`inf-codes/inf/.github/workflows/relay.yml@refs/heads/main`. Для окружения
`sites-production` разрешите только ветку `main`. Секреты сайтам не требуются.
Раннер передаёт SHA через `/run/inf-sites-deploy.sock`. Он не получает доступ к
Docker, исходникам службы, ключам TLS или конфигурации relay.

[Служба](host/deploy.sh) самостоятельно получает публичную ветку, проверяет
коммит и отсутствие более новых изменений сайтов. Она сверяет файлы сборки
и Compose с установленными администратором, [собирает](host/build.sh) образы
и проверяет оба приложения вместе с API поиска. До успешной проверки
`.env` хранит предыдущий тег. При сбое активации служба возвращает прежнюю пару
образов. При первом запуске без предыдущей версии останавливает оба контейнера.
Если проблема проявилась позже, отмените проблемное изменение новым коммитом
и дождитесь выпуска из `main`.

## Установка на хост

Используйте хост с nginx, Git, Docker Engine, Compose, curl, jq, Certbot и
выделенным пользователем `inf-runner` из инструкции relay. Запускайте команды
из проверенного каталога `deployment/sites` от имени администратора. При
изменении файлов службы, Dockerfile или Compose обновите копии на хосте до
выпуска. Настройки nginx тоже устанавливает администратор.

```sh
dest=/opt/inf-codes/sites
install -d -m 0700 "$dest" "$dest/host"
install -m 0600 Dockerfile Dockerfile.dockerignore compose.yaml "$dest/"
install -m 0700 host/build.sh host/deploy.sh "$dest/host/"
install -m 0644 host/inf-sites-deploy.socket host/inf-sites-deploy@.service /etc/systemd/system/
test -d "$dest/source.git" || git init --bare --initial-branch=main "$dest/source.git"
systemctl daemon-reload
systemctl enable --now inf-sites-deploy.socket
```

Направьте оба домена на хост. Сначала установите HTTP-конфигурацию, проверьте
nginx и получите сертификат для двух имён через существующую учётную запись
Let's Encrypt. После первого выпуска включите HTTPS.

```sh
install -d /var/www/letsencrypt
install -m 0644 nginx/sites-http.conf /etc/nginx/conf.d/
nginx -t && systemctl reload nginx
certbot certonly --webroot -w /var/www/letsencrypt --cert-name inf.codes -d inf.codes -d docs.inf.codes
install -m 0644 nginx/inf-sites.conf /etc/nginx/snippets/
install -m 0644 nginx/sites-https.conf /etc/nginx/conf.d/
nginx -t && systemctl reload nginx
certbot renew --cert-name inf.codes --dry-run --run-deploy-hooks
```

Оставьте включённым таймер Certbot и общий deploy hook с проверкой
`nginx -t` перед перезагрузкой конфигурации. Не копируйте приватные ключи
в репозиторий, образ или рабочую папку раннера.

## Проверка

На хосте из `/opt/inf-codes/sites` выполните `docker compose ps` и сравните
оба тега с SHA задания GitHub. При сбое проверьте
`journalctl -u 'inf-sites-deploy@*' --since '30 minutes ago'`. После выпуска
только сайтов время запуска контейнера relay должно остаться прежним.

Из корня репозитория с установленными зависимостями и Chrome выполните
проверку снаружи.

```sh
WEB_URL=https://inf.codes DOCS_URL=https://docs.inf.codes bun test ./apps/web/tests/sites.browser.ts
```

Для локальной проверки закоммиченной версии используйте свободные порты 3100 и
3101 и отдельное имя проекта. Браузерный сценарий без переменных проверяет
локальные адреса.

```sh
export SITES_TAG="$(git rev-parse HEAD)"
export COMPOSE_FILE=deployment/sites/compose.yaml COMPOSE_PROJECT_NAME=inf-sites-local
deployment/sites/host/build.sh "$SITES_TAG"
docker compose up --detach --no-build --wait --wait-timeout 60
bun test ./apps/web/tests/sites.browser.ts
docker compose stop
```
