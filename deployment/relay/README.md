# Relay на одном сервере

Клиенты подключаются к `wss://relay.inf.codes/v1/state`. nginx на хосте завершает
TLS и передаёт WebSocket в Docker Compose на `127.0.0.1:8787`. Обе стороны пары
должны попасть в один процесс. При его замене клиенты подключаются заново.

Compose включает публичное сопряжение через `INF_CODES_RELAY_PUBLIC=1`.
Любой пользователь может создать свою пару без регистрации. Доступ к чужой
паре это не даёт. На хосте не нужно хранить файлы устройств и ключ Noise.
Relay хранит до 1024 активных публичных пар в памяти и освобождает запись
после отключения обоих участников. nginx ограничивает один IP 64 соединениями
и 10 новыми запросами в секунду с запасом на одновременное переподключение.
В каждом направлении relay пропускает до 4 МиБ/с с запасом на первый 1 МиБ.
Малые кадры учитываются как минимум за 1 КиБ. У контейнера есть лимиты CPU,
памяти, процессов и журналов. Это не заменяет защиту от DDoS у провайдера.

Файл `relay.json` в этом режиме содержит `[]` или список ранее выданных
статических пар. Публичные подключения в файл не попадают. Для частного
сервера отключите публичный режим и укажите непустой список пар. Без явного
флага бинарник запускается только в частном режиме.

## Проверка и выпуск

[Relay and sites](../../.github/workflows/relay.yml) проверяет Rust, образ и запуск Compose
на одноразовой машине GitHub с синтетическими ключами. Для PR и веток кроме
`main` на этом работа заканчивается. При push с изменениями relay в `main` или
ручном запуске с целью `relay` или `all` на этой ветке за проверкой следует
деплой. Правки Markdown, [сайтов](../sites/README.md) и самого workflow
не перезапускают relay.

1. В организации для группы раннеров `relay-production` разрешите только
   `inf-codes/inf` и только `inf-codes/inf/.github/workflows/relay.yml@refs/heads/main`.
   Для публичного репозитория включите Allow public repositories в этой группе.
2. В репозитории ограничьте окружение `relay-production` веткой `main`.
   Сохраните конфигурацию relay в GitHub Secrets. При первом запуске без
   статических пар используйте пустой массив. Для миграции передайте в stdin
   содержимое прежнего `relay.json` вместо пустого массива.
   Файлы устройств и приглашения в CI и на сервер не передавайте.

   ```sh
   printf '[]' | gh secret set RELAY_CONFIG_JSON --repo inf-codes/inf --env relay-production
   ```
3. Раннер передаёт SHA и конфигурацию через локальный сокет. У него нет
   `sudo`, членства в группе `docker` и доступа к рабочему файлу конфигурации.
   Служба [deploy.sh](host/deploy.sh) сама получает публичный `main`, проверяет
   принадлежность коммита ветке и отсутствие более новых изменений relay.
   Она собирает образ из архива этого SHA, меняет конфигурацию и запускает
   Compose. При сбое запуска или проверки через nginx восстанавливает
   предыдущие образ и конфигурацию.

После смены секрета запустите workflow на `main` с целью `relay`. Файлы `host/`, nginx
и Compose устанавливает администратор. При изменении `compose.yaml` установите
проверенную версию на хост до деплоя. Код из рабочей папки раннера не запускается
от имени root.

## Первичная настройка хоста

Нужны Docker Engine с BuildKit и Compose, nginx, Certbot, Git, curl, jq,
Python 3 и systemd. Сначала проверьте отдельный SSH-вход по ключу.
Откройте только SSH и TCP 80/443. Укажите A-запись домена на адрес хоста.

- Уберите стандартный сайт nginx из активной конфигурации. Установите
  [relay-http.conf](nginx/relay-http.conf) в `/etc/nginx/conf.d/`, создайте
  `/var/www/letsencrypt`, проверьте `nginx -t` и перезагрузите конфигурацию.
  Выпустите сертификат через
  `certbot certonly --webroot -w /var/www/letsencrypt -d relay.inf.codes`.
  Затем установите [relay-https.conf](nginx/relay-https.conf) и повторите
  проверку и reload. Включите `certbot.timer` и deploy-hook
  `nginx -t && systemctl reload nginx`. Проверьте `certbot renew --dry-run --run-deploy-hooks`.
- Создайте `/etc/inf-codes/relay` с правами 0700. По защищённому каналу
  установите туда только `relay.json` с владельцем `root:10001` и правами 0440.
- Выполните из корня проверенного коммита на сервере от имени администратора
  для первого запуска. Dockerfile ограничивает контекст через
  [список разрешённых файлов](Dockerfile.dockerignore). Обновляйте его
  при изменении состава Cargo workspace.

```sh
set -eu
dest=/opt/inf-codes/relay
sha=$(git rev-parse HEAD)
install -d -m 0755 "$dest"
install -m 0644 deployment/relay/compose.yaml "$dest/"
git init --bare --initial-branch=main "$dest/source.git"
git archive "$sha" | docker build -f deployment/relay/Dockerfile -t "inf-codes-relay:$sha" -
printf 'RELAY_TAG=%s\n' "$sha" > "$dest/.env"
docker compose --project-directory "$dest" up -d --wait
```

Установите официальный Linux x64 runner с проверкой SHA-256 в
`/home/inf-runner/actions-runner` от имени отдельного пользователя `inf-runner`.
Зарегистрируйте его с меткой `inf-relay` в указанной группе и установите
сервис через `svc.sh install inf-runner`. До запуска положите
[runner.conf](host/runner.conf) в каталог переопределений его службы.

```sh
install -m 0755 deployment/relay/host/deploy.sh /usr/local/sbin/inf-relay-deploy
install -m 0644 deployment/relay/host/inf-relay-deploy* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now inf-relay-deploy.socket
```

## Проверки на сервере

```sh
cd /opt/inf-codes/relay
docker compose ps
docker compose images
journalctl -u 'inf-relay-deploy@*' -n 40
curl -sS --http1.1 -o /dev/null -w '%{http_code}\n' https://relay.inf.codes/v1/state \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='
```

Ожидаются один контейнер `healthy`, тег коммита и ответ 401 без токена.
Для проверки данных соедините две стороны отдельной тестовой пары, дождитесь
`ready`, передайте двоичные кадры в обе стороны и проверьте переподключение.
