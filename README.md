# Ежедневник Ганеши

Ежедневник с календарём, задачами, проектами и людьми. Нажмите на Ганешу, чтобы открыть мандалу с разделами. Можно создать задачу на одном устройстве и увидеть её в уже открытой вкладке на другом после возврата на вкладку.

[Открыть публичное демо](https://gushinetsn.github.io/ganesha-planner/). Демо содержит примеры и хранит пользовательские записи в браузере.

## Быстрый старт

Установите Bun по версии из `package.json` и Docker. Скопируйте `backend/.env.example` в `backend/.env`. Из корня репозитория запустите PostgreSQL, затем примените миграции и запустите ежедневник.

```sh
docker run --name ganesha-db -d -p 127.0.0.1:55432:5432 -e POSTGRES_USER=ganesha -e POSTGRES_PASSWORD=ganesha_dev -e POSTGRES_DB=ganesha -v ganesha-db:/var/lib/postgresql postgres:18-alpine
docker exec ganesha-db pg_isready -U ganesha -d ganesha
bun install --frozen-lockfile
bun run db:deploy
bun run dev
```

Откройте [ежедневник](http://127.0.0.1:3000/). Приложение и [API снимка](http://127.0.0.1:3000/api/planner) доступны на одном адресе. В свежей базе откроется пустой ежедневник.

- [Фронтенд и браузерные тесты](frontend/README.md)
- [API, миграции и HTTP-тесты](backend/README.md)
- [Документация](docs/README.md)
- [Карта репозитория](AGENTS.md)
