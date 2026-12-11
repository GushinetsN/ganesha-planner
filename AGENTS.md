# Работа с репозиторием

| Задача | Куда смотреть |
| --- | --- |
| Календарь, повестка и карта дня | `frontend/src/calendar/` |
| Форма задачи, задачи, проекты и люди | `frontend/src/records/planner-entries.js`, шаблон `entry-form-template` в `frontend/index.html`, разделы в `frontend/src/records/` |
| Мандала и навигация | `frontend/src/navigation/` |
| Стили, иллюстрации и колода | `frontend/styles/`, `frontend/assets/` |
| HTTP-клиент и снимок в браузере | `frontend/src/data/planner.js` |
| HTTP-контракты и правила API | `packages/contracts/src/index.ts`, `backend/src/modules/planner/` |
| Схема PostgreSQL и миграции | `backend/prisma/schema.prisma`, `backend/prisma/migrations/` |
| Автоматические проверки и Trivy | `.github/workflows/` |
| HTTP-тесты на PostgreSQL | `backend/tests/`, команды в [README API](backend/README.md) |
| Сквозные тесты в Chromium | `tests/e2e/`, команды в [README фронтенда](frontend/README.md) |
| План продукта и критерии приёмки | `docs/product/v1.md`, `docs/tasks/` |
| Публичный стенд на VPS и автодеплой | `.github/workflows/deploy.yml`, `Dockerfile`, `deploy/infra/`, `deploy/planner/`, `docs/operations/public-stand.md` |

Пишите README проекта на русском языке. Меняйте зависимости через Bun и сохраняйте `bun.lock`. Обновляйте карту при переносе файлов и подключении новых компонентов.

При изменении HTTP-запроса или ответа обновляйте Zod-контракт и HTTP-тесты. Изменения модели сопровождайте SQL-миграцией. Запускайте `bun run typecheck` и `bun run test` с отдельной тестовой PostgreSQL.

При изменении пользовательского сценария запускайте `bun run test:e2e`. После изменения путей фронтенда проверьте SVG, аватары и колоду по HTTP.
