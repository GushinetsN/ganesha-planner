# Публичный стенд на Ubuntu VPS

Ежедневник публикуется по адресу `https://mandala-ganesh.ru`. Любой посетитель может читать, создавать, менять и удалять записи. Стартовая БД пуста. Первую запись вводит владелец.

## Выкладка 1 декабря 2026 года

На Ubuntu 24.04.5 LTS (amd64) в `/opt/ganesha-planner` развернули ревизию `e764f5d` из `main`. Установили Docker Engine 29.10.1 и Compose 5.8.1. После сборки на диске оставалось 22 ГиБ. Образ приложения — `ganesha-planner:e764f5d`. При повторном выпуске используйте команды из раздела «Выпуск ежедневника».

Все четыре миграции применились. У приложения и PostgreSQL статус `healthy`. Перед открытием проверили страницу, CSS и `/api/planner` по HTTP. Снимок вернул по нулю задач, проектов и людей, `dailyCardId: null` и часовой пояс `Asia/Novosibirsk`. API также ответил по адресу `ganesha-web:3000` из сети Caddy. Порты 3000 и 5432 доступны только внутри сетей Docker. На попытки подключения извне VPS ответил TCP RST.

После переключения DNS оба авторитетных сервера REG.RU вернули адрес VPS для записи `A` и пустой ответ для `AAAA`. Новый IPv4 также подтвердили Google Public DNS и Cloudflare. Запустили Caddy из `/opt/vps-infra/compose.yaml`. Он получил сертификат Let’s Encrypt для `mandala-ganesh.ru` и опубликовал TCP 80 и 443.

Запрос по HTTP к домену с VPS вернул `308` на HTTPS. По HTTPS с проверкой доверия к сертификату страница, CSS и `/api/planner` вернули `200`. Внешний валидатор W3C получил страницу «Ежедневник Ганеши» и ответ API с типом `application/json`.

После обновления DNS-кэша повторили проверку с рабочей машины. HTTP-запрос вернул `308` на HTTPS, а страница и API по HTTPS — `200`. Проверили заголовок страницы и структуру JSON. Владелец подтвердил, что ежедневник открылся на телефоне.

## Один раз на VPS

Понадобятся SSH-доступ, права администрирования, свободные TCP-порты 80 и 443 и Docker Engine с Compose plugin. Для команд ниже используйте Bash из корня checkout проверенной версии. Проверьте `docker version` и `docker compose version`. Установку для конкретного выпуска Ubuntu описывает [Docker](https://docs.docker.com/engine/install/ubuntu/).

Для команд начальной настройки инфраструктуры определите функцию `infra`.

```bash
infra() { sudo docker compose -f /opt/vps-infra/compose.yaml "$@"; }
```

Общий Compose-проект `vps-infra` храните в отдельном каталоге. Он обслуживает все проекты на VPS. Для первого запуска:

```bash
sudo install -d -m 0755 /opt/vps-infra
sudo install -m 0644 deploy/infra/{compose.yaml,pg_hba.conf,Caddyfile} /opt/vps-infra/
sudo install -d -m 0700 /etc/vps-infra
sudo sh -ec 'umask 077; set -C; openssl rand -hex 32 > /etc/vps-infra/postgres-password'
infra up -d --wait postgres
infra create caddy
```

Последняя команда создаёт веб-сеть и оставляет Caddy остановленным до проверки пустой базы. Пароль администратора хранится на VPS. Повторный запуск команды генерации при существующем файле завершится ошибкой, сохранив пароль.

Для роли `ganesha_app` сгенерируйте пароль командой `openssl rand -hex 32` и сохраните его в менеджере паролей. Полученные 64 шестнадцатеричных символа подходят для прямой подстановки в `DATABASE_URL`. Откройте `infra exec -u postgres postgres psql -X -v ON_ERROR_STOP=1 -d postgres`. На **новом** экземпляре выполните:

```sql
CREATE ROLE ganesha_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password ganesha_app
CREATE DATABASE ganesha OWNER ganesha_app;
REVOKE CONNECT ON DATABASE ganesha FROM PUBLIC;
\q
```

Введите пароль роли при запросе `\password`. Для уже подготовленного экземпляра проверьте роль и владельца базы командами psql `\du ganesha_app` и `\l ganesha`. Администрирование идёт по Unix-сокету от пользователя ОС `postgres`. Приложение подключается по SCRAM к `postgres:5432/ganesha`.

Для нового проекта создайте отдельную БД и роль. Добавьте их пару перед `reject` в установленном `pg_hba.conf`, подключите PostgreSQL к внутренней сети проекта и перечитайте правила командой `infra exec -u postgres postgres psql -d postgres -c 'SELECT pg_reload_conf()'`. Новую веб-сеть и маршрут домена добавляйте в действующие файлы инфраструктуры с сохранением конфигурации остальных проектов. Данные PostgreSQL 18 хранятся в именованном томе по пути `/var/lib/postgresql` внутри контейнера. У Caddy свои тома для сертификатов и конфигурации.

## Автоматический выпуск из GitHub Actions

После мерджа в `main` workflow `Deploy` проверяет, что CI и Trivy прошли для текущего коммита этой ветки. Затем он передаёт этот SHA команде `deploy-ganesha-planner` по SSH. Скрипт на VPS сверяет SHA с актуальной веткой `main`, подтверждает мердж и обе проверки, запускает миграции и проверяет сайт и API.

В GitHub Actions Secret `GANESHA_DEPLOY_SSH_KEY` хранится закрытая часть отдельного ключа для выпуска. На VPS этому ключу разрешён только запуск команды выкладки. Переменная `GANESHA_DEPLOY_KNOWN_HOSTS` содержит проверенный открытый ключ SSH-сервера, привязанный к `mandala-ganesh.ru`.

Статус `ganesha-planner/vps-release-attempt` закрепляет SHA за запуском до SSH и ведёт на его журнал. Если выпуск завершился ошибкой, устраните причину и перезапустите этот `Deploy` по ссылке из статуса. Повтор проходит для исходного SHA, пока он остаётся в `main` и обе проверки успешны. После смены `main` workflow сообщит о пропуске.

При сбое до регистрации или по истечении 30 дней с первого запуска можно выпустить текущий проверенный `main` [штатной ручной командой](#выпуск-ежедневника).

Если изменился `deploy/planner/compose.yaml`, обновите защищённую копию `/etc/ganesha-planner/compose.yaml` [под общей блокировкой](#восстановление-на-vps) перед повторным выпуском. Результат и тег образа видны в журнале workflow `Deploy`.

## Выпуск ежедневника

Для штатного ручного выпуска на настроенном VPS выполните команду.

```bash
sudo -n /usr/local/sbin/deploy-ganesha-planner
```

Команда проверяет CI и Trivy для текущего `main`, действует под общей с автодеплоем блокировкой и использует защищённые `/etc/ganesha-planner/app.env` и `/etc/ganesha-planner/compose.yaml`. Тег образа и результат проверки сайта и API видны в выводе команды.

## Первый выпуск на новом VPS

На новом VPS перед установкой серверной команды создайте из `deploy/planner/.env.example` файл `deploy/planner/.env` с правами `0600`. Укажите пароль роли в `DATABASE_URL`. В `APP_VERSION` укажите результат `git rev-parse --short HEAD` для проверенной ревизии. Собирайте образ из чистого checkout этой ревизии.

```bash
bootstrap_planner() { sudo docker compose --env-file deploy/planner/.env -f deploy/planner/compose.yaml "$@"; }
release=$(git rev-parse --short HEAD)
grep -Fxq "APP_VERSION=$release" deploy/planner/.env &&
  sudo docker build -t "ganesha-planner:$release" . &&
  bootstrap_planner config -q &&
  bootstrap_planner run --rm --no-deps app bun run db:deploy &&
  bootstrap_planner up -d --wait --wait-timeout 120 app
```

Четыре исходные миграции создают таблицы и служебную строку ежедневника. При ошибке сборки или миграции цепочка останавливается до замены работающего контейнера. Вывод `bootstrap_planner ps` показывает состояние приложения. Для диагностики выполните `bootstrap_planner logs --tail 50 app`. Образ проверяет доступность БД через чтение снимка.

### Проверка перед первой публикацией

Пока Caddy остановлен, выполните:

```bash
bootstrap_planner exec -T app bun -e '
  const response = await fetch("http://127.0.0.1:3000/api/planner");
  if (response.status !== 200) throw Error("HTTP " + response.status);
  const s = await response.json();
  if (![s.tasks, s.projects, s.people].every(xs => Array.isArray(xs) && xs.length === 0)
      || s.dailyCardId !== null || s.timeZone !== "Asia/Novosibirsk") {
    throw Error("Проверьте выбранную БД и том перед первым открытием");
  }
  console.log("Пустой ежедневник готов");
'
```

Эта проверка пустой базы нужна только перед первым открытием. `bootstrap_planner ps --all app` показывает тег образа и статус здоровья контейнера. При сбое первой миграции сохраните вывод `db:deploy`. Для диагностики новой базы используйте `infra` и `bootstrap_planner`. Перед повтором сверьте фактическую схему с SQL миграции.

### DNS и HTTPS

Направьте запись `A` корневого домена на IPv4 VPS. Если есть `AAAA`, её адрес должен вести на доступный IPv6 того же VPS. С внешней машины проверьте `dig +short A mandala-ganesh.ru` и `dig +short AAAA mandala-ganesh.ru`. Откройте TCP 80/443 в настройках провайдера и Ubuntu, сохранив SSH-доступ. На VPS выполните:

```bash
infra run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile &&
  infra up -d caddy
infra logs --tail 50 caddy
```

С внешней машины проверьте `curl -sSI http://mandala-ganesh.ru/` → 308 на HTTPS, `curl -fsS https://mandala-ganesh.ru/` → HTML и `curl -fsS https://mandala-ganesh.ru/api/planner` → JSON. Используйте обычную проверку сертификата. Откройте страницу на телефоне. У `app` и `postgres` в выводе `bootstrap_planner ps` и `infra ps` должны отсутствовать привязки портов к хосту. На публичных адресах VPS подключения к TCP 3000 и 5432 должны отклоняться или истекать по тайм-ауту. [Автоматический HTTPS в Caddy](https://caddyserver.com/docs/automatic-https)

## Восстановление на VPS

Для ручной правки защищённой конфигурации, исправления миграции или отката откройте сессию администратора с той же блокировкой, которую использует команда выкладки.

```bash
sudo /usr/bin/flock --exclusive --close /etc/ganesha-planner/.deploy.lock /bin/bash --noprofile --norc
```

В этой сессии определите функцию для запуска Compose с указанным тегом образа.

```bash
planner_release() {
  local version="$1"
  shift
  APP_VERSION="$version" /usr/bin/docker compose --project-name ganesha-planner \
    --project-directory /etc/ganesha-planner \
    --env-file /etc/ganesha-planner/app.env -f /etc/ganesha-planner/compose.yaml "$@"
}
```

После восстановления завершите сессию командой `exit`. Чтобы повторить штатный выпуск после исправления, запустите его после освобождения блокировки.

### Если миграция завершилась ошибкой

Сохраните код Prisma из журнала выпуска. При отказе подключения до начала миграции (например, `P1000`) исправьте параметры в защищённом `/etc/ganesha-planner/app.env` под блокировкой. Затем завершите сессию восстановления и повторите выпуск.

Если SQL уже выполнялся (`P3018`), Prisma сохраняет ошибку. Следующий `db:deploy` может вернуть `P3009` даже после исправления данных. Посмотрите имя и журнал незавершённой миграции из сессии восстановления.

```bash
docker compose -f /opt/vps-infra/compose.yaml exec -T -u postgres postgres psql -d ganesha -c \
  'SELECT migration_name, logs FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;'
```

Миграция `20261128010000_unicode_directory_names` выполняется в одном атомарном блоке. Если она остановилась из-за совпадающих имён, проверьте, что функция `public.directory_name_key(text)` отсутствует, а столбец `name_key` по-прежнему есть в `public.projects` и `public.people`. Переименуйте конфликтующие записи по ID из журнала, согласовав новые имена с владельцем. Затем возьмите тег образа из журнала неудачной сборки и отметьте откат миграции.

```bash
read -r -p 'Тег образа неудачного выпуска: ' failed_release
[[ "$failed_release" =~ ^[0-9a-f]{7,40}$ ]] &&
  planner_release "$failed_release" run --rm --no-deps -T app \
    bun run --cwd backend --bun prisma migrate resolve --rolled-back 20261128010000_unicode_directory_names
```

Команда `resolve` меняет только журнал Prisma. Для другой миграции сначала сверьте фактическую схему и данные с её SQL. При частичном применении требуется план восстановления с учётом уже выполненных шагов. После успешного восстановления выйдите из сессии и повторите выпуск. [Подробности миграции имён](../../backend/README.md#запуск-и-миграции)

### Если контейнер нового выпуска не прошёл проверку здоровья

Если миграции завершились успешно и контейнер уже использует новый образ, исправьте конфигурацию в сессии под блокировкой. Возьмите тег целевого образа из журнала проверенного выпуска. Команды сверяют его с образом контейнера, пересоздают только `app` с исправленной конфигурацией и проверяют сайт и API.

```bash
read -r -p 'Тег целевого образа: ' failed_release
[[ "$failed_release" =~ ^[0-9a-f]{7,40}$ ]] &&
  image_ref=$(docker inspect --format '{{.Config.Image}}' ganesha-planner-app-1) &&
  [[ "$image_ref" == "ganesha-planner:$failed_release" ]] &&
  planner_release "$failed_release" up -d --force-recreate --no-deps --wait --wait-timeout 120 app &&
  curl -fsS -o /dev/null https://mandala-ganesh.ru/ &&
  curl -fsS -o /dev/null https://mandala-ganesh.ru/api/planner
```

### Возврат предыдущего образа

Перед откатом подтвердите совместимость схемы с предыдущей версией. Тег прежнего образа есть в строке `previous image is` журнала выпуска. В сессии восстановления под блокировкой укажите этот тег и проверьте результат.

```bash
read -r -p 'Тег предыдущего образа: ' rollback_release
[[ "$rollback_release" =~ ^[0-9a-f]{7,40}$ ]] &&
  docker image inspect "ganesha-planner:$rollback_release" --format '{{.Id}}' &&
  planner_release "$rollback_release" up -d --no-deps --wait --wait-timeout 120 app &&
  planner_release "$rollback_release" ps --all app &&
  curl -fsS -o /dev/null https://mandala-ganesh.ru/api/planner
```

Сверьте тег и статус здоровья контейнера. Для несовместимой миграции нужен отдельный план восстановления данных. Постоянные тома остаются за инфраструктурным Compose при всех операциях выпуска приложения.
