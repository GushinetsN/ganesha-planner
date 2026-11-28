# Работа с репозиторием

| Задача | Куда смотреть |
| --- | --- |
| Календарь, повестка и карта дня | `frontend/src/calendar/` |
| Форма задачи, задачи, проекты и люди | `frontend/src/records/planner-entries.js`, шаблон `entry-form-template` в `frontend/index.html`, разделы в `frontend/src/records/` |
| Мандала и навигация | `frontend/src/navigation/` |
| Стили, иллюстрации и колода | `frontend/styles/`, `frontend/assets/` |
| План продукта и критерии приёмки | `docs/product/v1.md`, `docs/tasks/` |

Пишите README проекта на русском языке. Меняйте зависимости через Bun и сохраняйте `bun.lock`. Обновляйте карту при переносе файлов и добавлении API, контрактов, миграций или команд проверки.

Запускайте интерфейс командой `python -m http.server 8000 --bind 127.0.0.1 --directory frontend`. После изменения путей проверьте четыре раздела мандалы, формы, SVG, аватары и колоду по HTTP. Шаги описаны в [README фронтенда](frontend/README.md).
