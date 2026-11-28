# Ежедневник Ганеши

Ежедневник с календарём, задачами, проектами и людьми. Нажмите на Ганешу, чтобы открыть мандалу с разделами.

[Открыть публичное демо](https://gushinetsn.github.io/ganesha-planner/). Демо содержит примеры и хранит пользовательские записи в браузере.

## Быстрый старт

Установите Bun по версии из `package.json`, Docker и Python 3. Скопируйте `backend/.env.example` в `backend/.env`. Из корня репозитория запустите PostgreSQL, затем примените миграции и запустите API:

```sh
docker run --name ganesha-db -d -p 127.0.0.1:55432:5432 -e POSTGRES_USER=ganesha -e POSTGRES_PASSWORD=ganesha_dev -e POSTGRES_DB=ganesha -v ganesha-db:/var/lib/postgresql postgres:18-alpine
docker exec ganesha-db pg_isready -U ganesha -d ganesha
bun install --frozen-lockfile
bun run db:deploy
bun run dev
```

Во втором терминале из корня запустите фронтенд:

```sh
python -m http.server 8000 --bind 127.0.0.1 --directory frontend
```

Откройте [локальный интерфейс](http://127.0.0.1:8000/) и [снимок API](http://127.0.0.1:3000/api/planner).

- [Фронтенд](frontend/README.md)
- [API, миграции и HTTP-тесты](backend/README.md)
- [Документация](docs/README.md)
- [Карта репозитория](AGENTS.md)
