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

planner_check_https() {
  local path status
  for path in / /api/planner; do
    if ! status=$(curl -q -sS --max-time 10 --noproxy mandala-ganesh.ru \
         --resolve mandala-ganesh.ru:443:127.0.0.1 --output /dev/null \
         --write-out '%{http_code}' "https://mandala-ganesh.ru$path") || [[ "$status" != 200 ]]; then
      printf 'Проверка HTTPS для %s не прошла (HTTP %s).\n' "$path" "${status:-000}" >&2
      return 1
    fi
  done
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

### Если Compose прервал замену контейнера или проверка здоровья завершилась ошибкой

Работайте в сессии под общей блокировкой. Найдите последнюю попытку со строкой `Releasing …` для полного SHA текущего checkout и подтвердите успешное завершение миграций по журналу этой попытки. Сверьте журналы более поздних попыток и текущее состояние контейнера, сайта и API. Продолжайте, если сбой по-прежнему актуален и его причина устранена. Если в сервисе остался только прежний `app` и он работает, выйдите из сессии и повторите выпуск штатной командой. Это подходит после успешного автоматического отката и при прерывании до создания временной замены. Если после прерванного отката прежний `app` остался в состоянии `created` или `exited`, восстановите целевой выпуск командой ниже.

Возьмите из одной строки `Releasing …; previous image is …` полный SHA выпуска, прежний образ с тегом и его ID. Перед заменой команда сверит образ в конфигурации Compose и проверит статус Prisma для целевого выпуска. Если выпуск или автоматический откат прервались во время замены, Compose может оставить временный контейнер с целевым или прежним образом. Команда сверит образы и удалит только проверенные остановленные временные контейнеры, которые могут помешать Compose.

```bash
recover_planner_app() {
  local release_sha checkout_sha release_tag target_ref compose_ref target_id previous_ref previous_id confirmation
  local listed id details name image_ref image_id state health oneoff
  local canonical_id='' named_canonical_id previous_container_id='' previous_container_state=''
  local -a container_ids=() temporary_ids=() temporary_names=() rollback_temporary_names=()

  if ! IFS= read -r -p 'Полный SHA из строки Releasing: ' release_sha ||
     ! read -r -p 'Прежний образ с тегом и его ID из этой строки: ' previous_ref previous_id ||
     [[ ! "$release_sha" =~ ^[0-9a-f]{40}$ ||
        ! "$previous_ref" =~ ^ganesha-planner:[0-9a-f]{7,40}$ ||
        ! "$previous_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    printf '%s\n' 'Восстановление остановлено. Сверьте данные со строкой Releasing.' >&2
    return 1
  fi

  if ! checkout_sha=$(git -C /opt/ganesha-planner rev-parse --verify HEAD) ||
     [[ "$checkout_sha" != "$release_sha" ]] ||
     ! release_tag=$(git -C /opt/ganesha-planner rev-parse --short "$release_sha") ||
     [[ ! "$release_tag" =~ ^[0-9a-f]{7,40}$ ]]; then
    printf '%s\n' 'Восстановление остановлено. Checkout должен соответствовать SHA выпуска.' >&2
    return 1
  fi
  target_ref="ganesha-planner:$release_tag"
  if ! compose_ref=$(planner_release "$release_tag" config --images app) || [[ "$compose_ref" != "$target_ref" ]]; then
    printf 'Восстановление остановлено. Compose должен использовать образ %s.\n' "$target_ref" >&2
    return 1
  fi
  target_id=$(docker image inspect --format '{{.Id}}' "$target_ref") || return 1
  [[ "$target_id" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  planner_release "$release_tag" ps --all app || return 1
  IFS= read -r -p 'Сбой актуален, миграции выпуска завершены. Введите yes: ' confirmation &&
    [[ "$confirmation" == yes ]] || return 1
  planner_release "$release_tag" run --rm --no-deps -T app \
    bun run --cwd backend --bun prisma migrate status </dev/null || return 1

  listed=$(docker container ls --all --quiet --no-trunc \
    --filter label=com.docker.compose.project=ganesha-planner \
    --filter label=com.docker.compose.service=app) || return 1
  if [[ -n "$listed" ]]; then
    mapfile -t container_ids <<< "$listed"
  fi
  for id in "${container_ids[@]}"; do
    [[ "$id" =~ ^[0-9a-f]{64}$ ]] || return 1
    details=$(docker container inspect --format \
      '{{.Name}} {{.Config.Image}} {{.Image}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{if eq (index .Config.Labels "com.docker.compose.oneoff") "True"}}True{{else}}False{{end}}' "$id") || return 1
    IFS=' ' read -r name image_ref image_id state health oneoff <<< "$details"
    [[ "$oneoff" == True ]] && continue
    if [[ ! "$state" =~ ^(created|dead|exited|restarting|running)$ ||
          ! "$health" =~ ^(healthy|none|starting|unhealthy)$ ]]; then
      printf 'Восстановление остановлено. Неизвестное состояние контейнера %s (%s, %s).\n' "$name" "$state" "$health" >&2
      return 1
    fi
    if [[ "$name" == /ganesha-planner-app-1 ]]; then
      canonical_id=$id
      if [[ "$image_ref" == "$target_ref" && "$image_id" == "$target_id" ]]; then
        continue
      fi
      if [[ "$image_ref" == "$previous_ref" && "$image_id" == "$previous_id" ]]; then
        previous_container_id=$id
        previous_container_state=$state
        continue
      fi
    fi
    if [[ "$name" =~ ^/[0-9a-f]{12}_ganesha-planner-app-1$ &&
          ( ( "$image_ref" == "$target_ref" && "$image_id" == "$target_id" ) ||
            ( "$image_ref" == "$previous_ref" && "$image_id" == "$previous_id" ) ) &&
          ( "$state" == created || "$state" == exited ) ]]; then
      temporary_ids+=("$id")
      temporary_names+=("$name")
      if [[ "$image_ref" == "$previous_ref" && "$image_id" == "$previous_id" ]]; then
        rollback_temporary_names+=("$name")
      fi
      continue
    fi
    printf 'Восстановление остановлено. Неожиданный контейнер app %s (%s, %s).\n' "$name" "$image_ref" "$state" >&2
    return 1
  done

  named_canonical_id=$(docker container ls --all --quiet --no-trunc \
    --filter 'name=^/ganesha-planner-app-1$') || return 1
  if [[ "$named_canonical_id" != "$canonical_id" ]]; then
    printf '%s\n' 'Восстановление остановлено. Имя ganesha-planner-app-1 занято непроверенным контейнером.' >&2
    return 1
  fi

  if [[ -n "$canonical_id" ]]; then
    for name in "${rollback_temporary_names[@]}"; do
      if [[ "$name" != "/${canonical_id:0:12}_ganesha-planner-app-1" ]]; then
        printf 'Восстановление остановлено. Временный контейнер отката %s не соответствует текущему app.\n' "$name" >&2
        return 1
      fi
    done
  fi
  if [[ -n "$previous_container_id" &&
        " ${temporary_names[*]} " != *" /${previous_container_id:0:12}_ganesha-planner-app-1 "* &&
        ( ${#temporary_ids[@]} -ne 0 || ! "$previous_container_state" =~ ^(created|exited)$ ) ]]; then
    printf '%s\n' 'Восстановление остановлено. У прежнего контейнера нет ожидаемой временной замены.' >&2
    return 1
  fi
  if [[ -z "$canonical_id" && ${#temporary_ids[@]} -gt 0 ]]; then
    temporary_ids=("${temporary_ids[@]:1}")
  fi
  if (( ${#temporary_ids[@]} )); then
    docker container rm "${temporary_ids[@]}" || return 1
  fi

  planner_release "$release_tag" up -d --force-recreate --no-deps --wait --wait-timeout 120 app &&
    planner_check_https
}
recover_planner_app
```

### Возврат предыдущего образа

Из журнала проблемного выпуска возьмите тег собранного образа. Тег и ID предыдущего образа возьмите из строки `Releasing …; previous image is …` того же запуска.

Выполняйте откат, если в сервисе остался один обычный контейнер `ganesha-planner-app-1`. При прерванной замене сначала выполните [восстановление приложения](#если-compose-прервал-замену-контейнера-или-проверка-здоровья-завершилась-ошибкой), затем заново оцените необходимость отката.

Выполните блок целиком в сессии восстановления под общей блокировкой. Сопоставьте тег и время создания контейнера с журналами выбранной и более поздних попыток. Один тег может остаться после пересоздания контейнера. Если более поздняя проверка выпуска прошла успешно, в том числе со строкой `Already deployed: …`, прекратите откат по журналу старого сбоя. Повторный запуск может подтвердить работоспособность того же контейнера без пересоздания. Проверьте текущее состояние контейнера, сайта и API. Если сведения о более поздних попытках недоступны или текущий сбой не подтверждён, остановитесь.

Сверьте журнал Prisma и схему рабочей БД с SQL затронутых миграций и требованиями предыдущей версии. Учтите попытки, которые могли изменить схему до замены контейнера. Вводите `yes`, только если удалось подтвердить текущий сбой, однозначно связать контейнер с выбранной попыткой и подтвердить совместимость схемы.

```bash
rollback_planner_release() {
  local failed_release rollback_release rollback_image_id compose_ref
  local snapshot current_snapshot container_id image_ref active_image_id created_at confirmation local_image_id
  local listed id oneoff
  local -a app_ids=()
  local container=ganesha-planner-app-1
  local format='{{.Id}} {{.Config.Image}} {{.Image}} {{.Created}}'
  local -a postgres=(docker compose -f /opt/vps-infra/compose.yaml exec -T -u postgres postgres)

  if ! read -r -p 'Тег образа выпуска для отката: ' failed_release ||
     ! read -r -p 'Тег предыдущего образа: ' rollback_release ||
     ! read -r -p 'ID предыдущего образа из журнала: ' rollback_image_id ||
     [[ ! "$failed_release" =~ ^[0-9a-f]{7,40}$ || ! "$rollback_release" =~ ^[0-9a-f]{7,40}$ ||
        "$failed_release" == "$rollback_release" || ! "$rollback_image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    printf '%s\n' 'Откат остановлен. Укажите два разных тега и ID предыдущего образа из журнала.' >&2
    return 1
  fi

  if ! snapshot=$(docker container inspect --format "$format" "$container"); then
    printf '%s\n' 'Откат остановлен. Не удалось прочитать сведения о текущем контейнере.' >&2
    return 1
  fi
  read -r container_id image_ref active_image_id created_at <<< "$snapshot"
  printf 'Контейнер %s\nОбраз %s (%s)\nВремя создания %s\n' "$container_id" "$image_ref" "$active_image_id" "$created_at"
  if [[ "$image_ref" != "ganesha-planner:$failed_release" ]]; then
    printf '%s\n' 'Откат остановлен. Тег текущего контейнера отличается от тега выпуска.' >&2
    return 1
  fi

  if ! "${postgres[@]}" psql -X -v ON_ERROR_STOP=1 -d ganesha -c \
       "SET lock_timeout = '5s'; SELECT migration_name, started_at, finished_at, rolled_back_at FROM public._prisma_migrations ORDER BY started_at;" </dev/null ||
     ! "${postgres[@]}" pg_dump --schema-only --lock-wait-timeout=5s -d ganesha </dev/null; then
    printf '%s\n' 'Откат остановлен. Не удалось прочитать журнал миграций или схему рабочей БД.' >&2
    return 1
  fi

  if ! IFS= read -r -p 'Сбой актуален, контейнер соответствует попытке, схема совместима. Введите yes: ' confirmation ||
     [[ "$confirmation" != yes ]]; then
    printf '%s\n' 'Откат остановлен. Подтвердите актуальность сбоя, соответствие контейнера и совместимость схемы.' >&2
    return 1
  fi

  if ! local_image_id=$(docker image inspect --format '{{.Id}}' "ganesha-planner:$rollback_release") ||
     [[ "$local_image_id" != "$rollback_image_id" ]]; then
    printf '%s\n' 'Откат остановлен. Предыдущий образ недоступен или его ID отличается от ID в журнале.' >&2
    return 1
  fi
  if ! compose_ref=$(planner_release "$rollback_release" config --images app) ||
     [[ "$compose_ref" != "ganesha-planner:$rollback_release" ]]; then
    printf 'Откат остановлен. Compose должен использовать образ ganesha-planner:%s.\n' "$rollback_release" >&2
    return 1
  fi
  if ! current_snapshot=$(docker container inspect --format "$format" "$container") ||
     [[ "$current_snapshot" != "$snapshot" ]]; then
    printf '%s\n' 'Откат остановлен. Сведения о текущем контейнере изменились или стали недоступны.' >&2
    return 1
  fi

  if ! listed=$(docker container ls --all --quiet --no-trunc \
      --filter label=com.docker.compose.project=ganesha-planner \
      --filter label=com.docker.compose.service=app); then
    printf '%s\n' 'Откат остановлен. Не удалось получить список контейнеров app.' >&2
    return 1
  fi
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    oneoff=$(docker container inspect --format \
      '{{if eq (index .Config.Labels "com.docker.compose.oneoff") "True"}}True{{else}}False{{end}}' "$id") || return 1
    [[ "$oneoff" == True ]] || app_ids+=("$id")
  done <<< "$listed"
  if [[ ${#app_ids[@]} -ne 1 || "${app_ids[0]}" != "$container_id" ]]; then
    printf '%s\n' 'Откат остановлен. Нужен один проверенный контейнер app. При прерывании замены сначала выполните восстановление приложения и заново оцените необходимость отката.' >&2
    return 1
  fi

  planner_release "$rollback_release" up -d --no-deps --wait --wait-timeout 120 app &&
    planner_release "$rollback_release" ps --all app &&
    planner_check_https
}
rollback_planner_release
```

Сверьте тег и статус здоровья контейнера. Для несовместимой миграции нужен отдельный план восстановления данных. Постоянные тома остаются за инфраструктурным Compose при всех операциях выпуска приложения.
