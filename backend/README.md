# API ежедневника

API на Bun и Hono читает данные из PostgreSQL 18 через Prisma. Маршруты ежедневника используют общий Zod-контракт из `packages/contracts/`.

## Запуск и миграции

Используйте [быстрый старт из корня](../README.md). Укажите строку подключения в `backend/.env` по примеру `backend/.env.example` или в переменной окружения `DATABASE_URL`. Из корня выполните:

```sh
bun install --frozen-lockfile
bun run db:deploy
bun run dev
```

Первая миграция создаёт ежедневник с постоянным ID и часовым поясом `Asia/Novosibirsk`. Повторный `db:deploy` сохраняет данные. Локальный сервер обслуживает интерфейс и API на `127.0.0.1:3000`. Проверить снимок можно по [GET /api/planner](http://127.0.0.1:3000/api/planner).

При изменении модели в `prisma/schema.prisma` создайте миграцию на отдельной базе разработки командой `bun run --cwd backend --bun prisma migrate dev --name <имя>`. Храните схему и SQL-миграцию в одном коммите.

## Создание задачи

Отправьте JSON в `POST /api/tasks`. Обязательны `requestId` (UUID операции) и `title`. Остальные поля можно опустить: `description`, `date` (ГГГГ-ММ-ДД), `time` (ЧЧ:ММ), `tags` (массив строк), `projectId` и `ownerId`. Время требует даты.

Первая запись возвращает `201` и сохранённую задачу с ID и версией. Повтор того же запроса с тем же UUID возвращает задачу с `200`. Если этот UUID уже сохранил другие данные, сервер отвечает `409`.

## Изменение и удаление задач

Для `PATCH /api/tasks/{id}` отправьте изменённые поля и заголовок `If-Match: "1"` с версией, которую прочитали перед правкой. Успешная правка возвращает задачу с новой версией. Для `DELETE /api/tasks/{id}` нужен тот же заголовок. При успешном удалении ответ имеет статус `204`.

При конфликте версий API возвращает `412` и поле `current` с актуальной записью. Если запись уже удалена или недоступна, `current` равно `null`.

## HTTP-тесты

Запустите отдельную PostgreSQL для тестов:

```sh
docker run --name ganesha-test-db --rm -d -p 127.0.0.1:55433:5432 -e POSTGRES_USER=ganesha -e POSTGRES_PASSWORD=ganesha_test -e POSTGRES_DB=ganesha_test postgres:18-alpine
docker exec ganesha-test-db pg_isready -U ganesha -d ganesha_test
bun run test
bun run typecheck
```

Укажите адрес тестовой базы в `TEST_DATABASE_URL` в `backend/.env` или переменной окружения. Тесты создают временную схему, применяют миграции, отправляют HTTP-запросы на локальный порт Bun и удаляют созданную схему после прогона.
