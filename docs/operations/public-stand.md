# Публичный стенд на Ubuntu VPS

Ежедневник публикуется по адресу `https://mandala-ganesh.ru`. Любой посетитель может читать, создавать, менять и удалять записи. Стартовая БД пуста. Первую запись вводит владелец.

## Один раз на VPS

Понадобятся SSH-доступ, права администрирования, свободные TCP-порты 80 и 443 и Docker Engine с Compose plugin. Для команд ниже используйте Bash из корня checkout проверенной версии. Проверьте `docker version` и `docker compose version`. Установку для конкретного выпуска Ubuntu описывает [Docker](https://docs.docker.com/engine/install/ubuntu/).

В начале каждой SSH-сессии определите команды для обоих проектов:

```bash
infra() { sudo docker compose -f /opt/vps-infra/compose.yaml "$@"; }
planner() { sudo docker compose --env-file deploy/planner/.env -f deploy/planner/compose.yaml "$@"; }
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

## Выпуск ежедневника

При первом выпуске создайте из `deploy/planner/.env.example` файл `deploy/planner/.env` с правами `0600`. Укажите пароль роли в `DATABASE_URL`. Для следующих выпусков сохраняйте этот файл и пароль. В `APP_VERSION` укажите результат `git rev-parse --short HEAD` для проверенной ревизии. Собирайте образ из чистого checkout этой ревизии.

```bash
release=$(git rev-parse --short HEAD)
grep -Fxq "APP_VERSION=$release" deploy/planner/.env &&
  sudo docker build -t "ganesha-planner:$release" . &&
  planner config -q &&
  planner run --rm --no-deps app bun run db:deploy &&
  planner up -d --wait --wait-timeout 120 app
```

Четыре исходные миграции создают таблицы и служебную строку ежедневника. При ошибке сборки или миграции цепочка останавливается до замены работающего контейнера. Вывод `planner ps` показывает состояние приложения. Для диагностики выполните `planner logs --tail 50 app`. Образ проверяет доступность БД через чтение снимка.

### Проверка перед первой публикацией

Пока Caddy остановлен, выполните:

```bash
planner exec -T app bun -e '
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

Эта проверка пустой базы нужна только перед первым открытием. При повторном выпуске выполните `planner ps --all app`: в столбце `IMAGE` указан образ контейнера, а `(healthy)` в `STATUS` означает, что приложение отвечает на запрос к `/api/planner`. Если миграция завершилась ошибкой, этот статус относится к прежней версии. Исправьте причину ошибки и повторите всю цепочку из раздела «Выпуск ежедневника».

### DNS и HTTPS

Направьте запись `A` корневого домена на IPv4 VPS. Если есть `AAAA`, её адрес должен вести на доступный IPv6 того же VPS. С внешней машины проверьте `dig +short A mandala-ganesh.ru` и `dig +short AAAA mandala-ganesh.ru`. Откройте TCP 80/443 в настройках провайдера и Ubuntu, сохранив SSH-доступ. На VPS выполните:

```bash
infra run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile &&
  infra up -d caddy
infra logs --tail 50 caddy
```

С внешней машины проверьте `curl -sSI http://mandala-ganesh.ru/` → 308 на HTTPS, `curl -fsS https://mandala-ganesh.ru/` → HTML и `curl -fsS https://mandala-ganesh.ru/api/planner` → JSON. Используйте обычную проверку сертификата. Откройте страницу на телефоне. У `app` и `postgres` в выводе `planner ps` и `infra ps` должны отсутствовать привязки портов к хосту. На публичных адресах VPS подключения к TCP 3000 и 5432 должны отклоняться или истекать по тайм-ауту. [Автоматический HTTPS в Caddy](https://caddyserver.com/docs/automatic-https)

### Обновление и возврат предыдущего образа

Перед выпуском запишите тег работающего образа через `sudo docker inspect --format '{{.Config.Image}}' "$(planner ps -q app)"`. Сохраните этот образ на хосте. Проверьте совместимость изменений схемы с предыдущей версией. Для обновления используйте команды из раздела «Выпуск ежедневника» с тегом новой ревизии.

Если новую версию нужно снять и текущая схема совместима со старой, верните предыдущий тег в `APP_VERSION`, выполните `planner up -d --wait --wait-timeout 120 app` и прочитайте `/api/planner`. Для несовместимой миграции нужен отдельный план восстановления данных. Постоянные тома остаются за инфраструктурным Compose при всех операциях выпуска приложения.
