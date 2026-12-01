# Публичный стенд на Ubuntu VPS

Ежедневник публикуется по адресу `https://mandala-ganesh.ru`. Любой посетитель может читать, создавать, менять и удалять записи. Стартовая БД пуста. Первую запись вводит владелец.

## Один раз на VPS

Понадобятся SSH-доступ, права администрирования, свободные TCP-порты 80 и 443 и Docker Engine с Compose plugin. Для команд ниже используйте Bash из корня checkout проверенной версии. Проверьте `docker version` и `docker compose version`. Установку для конкретного выпуска Ubuntu описывает [Docker](https://docs.docker.com/engine/install/ubuntu/).

Общий Compose-проект `vps-infra` храните в отдельном каталоге. Он обслуживает все проекты на VPS. Для первого запуска:

```bash
sudo install -d -m 0755 /opt/vps-infra
sudo install -m 0644 deploy/infra/{compose.yaml,pg_hba.conf,Caddyfile} /opt/vps-infra/
sudo install -d -m 0700 /etc/vps-infra
sudo sh -ec 'umask 077; set -C; openssl rand -hex 32 > /etc/vps-infra/postgres-password'
infra() { sudo docker compose -f /opt/vps-infra/compose.yaml "$@"; }
infra up -d --wait postgres
infra create caddy
```

Последняя команда создаёт веб-сеть и оставляет Caddy остановленным до проверки пустой базы. Пароль администратора хранится на VPS. Повторный запуск команды генерации при существующем файле завершится ошибкой, сохранив пароль.

Подготовьте в менеджере паролей отдельный случайный пароль для `ganesha_app`, например 64 шестнадцатеричных символа. Откройте `infra exec -u postgres postgres psql -X -v ON_ERROR_STOP=1 -d postgres`. На **новом** экземпляре выполните:

```sql
CREATE ROLE ganesha_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password ganesha_app
CREATE DATABASE ganesha OWNER ganesha_app;
REVOKE CONNECT ON DATABASE ganesha FROM PUBLIC;
\q
```

Введите пароль роли при запросе `\password`. Для уже подготовленного экземпляра проверьте роль и владельца базы командами psql `\du ganesha_app` и `\l ganesha`. Администрирование идёт по Unix-сокету от пользователя ОС `postgres`. Приложение подключается по SCRAM к `postgres:5432/ganesha`.

Для нового проекта создайте отдельную БД и роль. Добавьте их пару перед `reject` в установленном `pg_hba.conf`, подключите PostgreSQL к внутренней сети проекта и перечитайте правила командой `infra exec -u postgres postgres psql -d postgres -c 'SELECT pg_reload_conf()'`. Новую веб-сеть и маршрут домена добавляйте в действующие файлы инфраструктуры с сохранением конфигурации остальных проектов. Данные PostgreSQL 18 хранятся в именованном томе по пути `/var/lib/postgresql` внутри контейнера. У Caddy свои тома для сертификатов и конфигурации.
